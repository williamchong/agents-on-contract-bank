// What the dashboard makes of the run's timeline: a plain sentence per line, the rule behind each refusal,
// what is still waiting, and the money each line moved for the bank map. The timeline comes from the
// control service; see docs/plan.md open question 23 and docs/architecture.md#story-lines.

import type { Tone } from '~/town/palette'
import { hkd } from './money'

export { hkd }

export interface ChainEvent {
  contract: string
  address: string
  name: string
  args: Record<string, unknown>
}

export interface Line {
  seq: number
  time: string
  block: string
  kind: 'allowed' | 'refused' | 'operator'
  actor: string
  channel: string
  action: string
  signers?: string[]
  role?: string
  tx?: string
  reason?: { error: string; args: unknown[] }
  // For a refusal, the money it would have moved.
  attempt?: { from: string; to: string; amount: string }
  events: ChainEvent[]
}

export interface Deployment {
  chainId: number
  contracts: Record<string, string>
  customers: Record<string, string>
  staff: Record<string, string>
  cash: Record<string, string>
  presets: { name: string; kind: 'routine' | 'adverse'; group?: string; control?: string }[]
  groups: string[]
  beats: { number: number; title: string; pointAt: string; claim: string }[]
}

// The lines of the ledger entries a line posted: each account, by its number in GeneralLedger.Account, and
// the amount in cents.
export function ledgerLines(line: Line): { account: number; amount: string }[] {
  return line.events
    .filter((e) => e.name === 'EntryPosted')
    .flatMap((e) => (e.args.lines as { account: number | string; amount: string }[]).map((l) => ({ account: Number(l.account), amount: String(l.amount) })))
}

// The general ledger accounts a line's entry moved.
export function accountsMoved(line: Line): number[] {
  return ledgerLines(line).map((l) => l.account)
}

// What the adverse view marks: a refusal, a figure or count that did not match the ledger, or an incident.
export function isAlarm(line: Line): boolean {
  return line.kind === 'refused' || line.events.some((e) => e.name === 'IncidentReported' || e.args.matched === false)
}

// The rule behind each refusal, in plain words, by the contract error that names it.
const reasons: Record<string, string> = {
  NotTeller: 'they hold no teller role at this branch',
  NotApprover: 'it is not theirs to approve',
  TellerCannotApprove: 'a teller cannot approve their own operation',
  AlreadyApproved: 'they have already approved it',
  RecoveredTheAccount: 'they recovered this customer’s account, so may not act for them',
  DailyLimitExceeded: 'over the daily limit',
  ERC20InsufficientUnfrozenBalance: 'that money is frozen',
  ERC20InsufficientBalance: 'there is not enough money in the account',
  ERC20UserRestricted: 'the account is not a customer of the bank',
  InvalidAccountNonce: 'that authorisation has already been used',
  AuthorisedForAnotherIntent: 'the customer authorised something else',
  InvalidPartnerSignature: 'it is not signed with the clearing system’s registered key',
  ReferenceUsed: 'that payment reference has been used before',
  UnknownPayment: 'there is no such payment waiting',
  AccessManagedUnauthorized: 'their role does not allow it',
  InvalidExecutionSignature: 'it is not signed by a device on the account',
  DrawerLimit: 'the drawer would go over its limit',
  InsufficientCash: 'there is not enough cash there',
  BlockedCustomer: 'the customer is blocked',
  NotSupervisor: 'it needs a supervisor of the branch',
  NotCustodian: 'it needs the branch’s vault custodian',
  ApproverIsMaker: 'the approver must be someone else',
  ApproverIsOfficer: 'the approver must be someone else',
  AlreadyActed: 'each step needs a different person',
  DispenseInProgress: 'a dispense is still in progress',
  DispenseTimedOut: 'the dispense timed out',
  FigureNotCurrent: 'a figure the ratios rest on has not been reconciled lately',
  PerCustomerCapExceeded: 'it would take the customer over the per-customer lending cap',
  TotalCapExceeded: 'it would take the bank over its total lending cap',
  OfficerCannotApprove: 'the credit officer cannot approve their own proposal',
  OwnLoan: 'staff may not lend to themselves',
  NotItsBorrower: 'only the borrower can accept the loan',
  NotCreditOfficer: 'the credit officer who proposed it has left',
  MandateTooSmall: 'the customer’s mandate does not cover what it would take',
  NotDrawn: 'the loan is not drawn',
  NotInDefault: 'only a loan in default is written off',
  NotThePaperProposed: 'it is not the proposal waiting',
  NoPaper: 'a rate proposal must name its paper',
  PayeeNotInEffect: 'the payee is not on the customer’s register, or is still in its waiting period',
  NotACustomer: 'a standing order inside the bank pays only another customer',
  NotActive: 'the standing order is no longer active',
  NotItsPayer: 'only the payer can cancel the order',
  EnforcedPause: 'the bank is paused, so no money moves',
  UnknownSale: 'there is no approved sale of that amount waiting',
  TimelockUnexpectedOperationState: 'governance’s time lock has not yet run its course',
  ERC20ExceededSupply: 'it would issue stablecoin beyond the reserve the custodian confirmed: the buffer is used up by funds still in transit',
  ERC20ExpiredCollateral: 'the custodian’s confirmation of the reserve is stale, so no stablecoin is issued',
  UnknownRelease: 'there is no release of that amount due back from the reserve',
  BelowBufferTarget: 'it would take the reserve below the stablecoin outstanding plus the buffer target',
}

// A ratio refusal names the ratio and what the loan would have left it at, in basis points.
const ratioNames: Record<string, string> = { CapitalRatioBelowMinimum: 'capital', LiquidityRatioBelowMinimum: 'liquidity' }
const percent = (bps: unknown) => `${(Number(bps) / 100).toFixed(2)}%`

export function reasonOf(line: Line): string {
  const error = line.reason?.error ?? 'Unknown'
  const ratio = ratioNames[error]
  if (ratio && line.reason) {
    const [left, minimum] = line.reason.args
    return `the ${ratio} ratio would fall to ${percent(left)}, below its minimum of ${percent(minimum)}`
  }
  return reasons[error] ?? error.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
}

// Head office's functions are named as functions; people and machines with "the".
const functions = new Set(['compliance', 'finance', 'risk', 'support', 'back office', 'IT security', 'anyone', 'operator'])

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function who(actor: string): string {
  if (functions.has(actor)) return capitalise(actor)
  if (actor === 'ATM') return 'The ATM'
  return /^[A-Z]/.test(actor) ? actor : `The ${actor}`
}

// One plain sentence per line: who did what, or what they attempted and the rule that stopped it.
export function sentence(line: Line): string {
  const actor = who(line.actor)
  if (line.kind === 'operator') return `Operator: ${line.action}.`
  if (line.kind === 'refused') return `Refused: ${actor} tried to ${line.action}, but ${reasonOf(line)}.`
  return `${actor}: ${line.action}.`
}

// Names for the addresses the dashboard knows: customers, staff and the bank's contracts.
export function namer(d: Deployment): (address: string) => string {
  const names = new Map<string, string>()
  for (const [n, a] of Object.entries(d.customers)) names.set(a.toLowerCase(), n)
  for (const [n, a] of Object.entries(d.staff)) names.set(a.toLowerCase(), `the ${n}`)
  for (const [n, a] of Object.entries(d.contracts)) names.set(a.toLowerCase(), `the ${n} module`)
  return (address) => names.get(String(address).toLowerCase()) ?? `${String(address).slice(0, 8)}…`
}

export interface Waiting {
  key: string
  what: string
  since: number
}

const approvers = ['a supervisor', 'the branch manager', 'compliance']

// Everything started and not yet finished, worked out from the timeline's events.
export function waiting(lines: Line[], name: (address: string) => string): Waiting[] {
  const open = new Map<string, Waiting>()
  const add = (key: string, what: string, since: number) => open.set(key, { key, what, since })
  for (const line of lines) {
    for (const e of line.events) {
      const a = e.args
      // A cash order's banking carries the ledger entry's reference beside the order's id; the order is
      // what was waiting.
      const ref = String(e.name === 'CashBanked' ? a.id : (a.ref ?? a.id ?? ''))
      const k = `${e.contract}:${ref}`
      const money = hkd(a.amount as string | undefined)
      switch (e.name) {
        case 'OperationOpened':
          if (Number(a.required) > 0) add(k, `${name(String(a.customer))}’s ${money} at the branch, waiting for ${approvers[0]}`, line.seq)
          break
        case 'OperationApproved': {
          const n = Number(a.approved)
          const item = open.get(k)
          if (item) item.what = item.what.replace(/waiting for .*$/, `waiting for ${approvers[n] ?? 'the last approver'}`)
          break
        }
        case 'WithdrawalHeld':
          add(k, `${name(String(a.customer))}’s ${money} at the ATM, waiting for the dispense`, line.seq)
          break
        case 'CreditReceived':
          if (Number(a.status) === 2) add(k, `${money} for ${name(String(a.beneficiary))}, waiting for compliance`, line.seq)
          if (Number(a.status) === 3) add(k, `${money} in suspense, for no account of the bank's`, line.seq)
          break
        case 'PaymentOrdered':
          add(k, `${name(String(a.payer))}’s payment of ${money}, ${Number(a.status) === 2 ? 'waiting for compliance' : 'queued to leave'}`, line.seq)
          break
        case 'PaymentQueued': {
          const item = open.get(k)
          if (item) item.what = item.what.replace('waiting for compliance', 'queued to leave')
          break
        }
        case 'Placed':
          add(`HoldRegister:${a.id}`, `a hold of ${money} on ${name(String(a.account))}: ${a.reason}`, line.seq)
          break
        case 'RecoveryProposed':
          add(k, `the recovery of ${name(String(a.account))}’s account, waiting for a supervisor`, line.seq)
          break
        case 'OrderProposed':
          add(k, `a cash order, waiting for a supervisor`, line.seq)
          break
        case 'LoanProposed':
          add(k, `a loan of ${money} to ${name(String(a.borrower))}, waiting for a supervisor`, line.seq)
          break
        case 'LoanApproved': {
          const item = open.get(k)
          if (item) item.what = item.what.replace('waiting for a supervisor', 'waiting for the customer to accept')
          break
        }
        // One proposal of each kind waits at a time, and a new one replaces it, so each is kept by its kind.
        case 'ProductRatesProposed': {
          const r = a.rates as { savingsBps: string; loanBps: string }
          add('Rates:products', `a savings rate of ${percent(r.savingsBps)} and a loan rate of ${percent(r.loanBps)}, waiting for governance`, line.seq)
          break
        }
        case 'AllowanceRatesProposed':
          add('Rates:allowance', 'new loss allowance rates, waiting for governance', line.seq)
          break
        case 'ProductRatesApplied':
          open.delete('Rates:products')
          break
        case 'AllowanceRatesApplied':
          open.delete('Rates:allowance')
          break
        case 'DisputeOpened':
          add(k, `${name(String(a.customer))}’s dispute of ${money}, waiting for back office and compliance`, line.seq)
          break
        case 'ReversalProposed': {
          const item = open.get(k)
          if (item) item.what = item.what.replace('waiting for back office and compliance', 'waiting for compliance')
          break
        }
        case 'OperationCarriedOut':
        case 'OperationRefused':
        case 'OperationCancelled':
        case 'WithdrawalDispensed':
        case 'WithdrawalReturned':
        case 'IncomingCleared':
        case 'IncomingReturned':
        case 'PaymentSent':
        case 'PaymentReturned':
        case 'AccountRecovered':
        case 'RecoveryCancelled':
        case 'CashMoved':
        case 'CashBanked':
        case 'CashCounted':
        case 'OrderCancelled':
        case 'DisputeReversed':
        case 'DisputeRejected':
        case 'LoanDrawn':
        case 'LoanRefused':
        case 'LoanCancelled':
          open.delete(k)
          break
        case 'Lifted':
          open.delete(`HoldRegister:${a.id}`)
          break
        case 'TopUpInstructed':
          add(k, `a top-up of ${money} to the reserve buffer, waiting for finance`, line.seq)
          break
        case 'ReserveReleased':
          add(k, `${money} due back from the reserve, waiting for the custodian`, line.seq)
          break
        case 'ReserveFunded':
        case 'ReserveReturned':
          open.delete(k)
          break
      }
    }
  }
  return [...open.values()]
}

// The token movements a line made, for the bank map's vans: who paid whom, and how much.
export interface Movement {
  from: string
  to: string
  amount: bigint
  channel: string
}

export function movements(line: Line): Movement[] {
  if (line.kind !== 'allowed') return []
  // A loan's tokens are created by the ledger, but come from the lending office that drew it; an instalment
  // ends at the lending office, where the tokens it repays are destroyed. Savings interest comes from the
  // ledger at head office, out of the bank's equity. A standing order's payment passes through its module,
  // so it is drawn from the payer straight to the payee, or to the post office for another bank. The scheduler
  // pays one order per line, so every payment on it has the same payer.
  const first = (name: string) => line.events.find((e) => e.name === name)?.address
  // A conversion ends at the reserve vault, where the deposit tokens it takes are destroyed, and a redemption's
  // tokens come from there.
  const lender = first('LoanDrawn') ?? first('Redeemed') ?? (first('InterestPaid') && first('EntryPosted'))
  const collector = (first('InstalmentCollected') ?? first('Converted'))?.toLowerCase()
  const relay = first('OrderPaid')?.toLowerCase()
  const transfers = line.events.filter((e) => e.contract === 'DepositToken' && e.name === 'Transfer')
  const payer = relay && transfers.find((e) => String(e.args.to).toLowerCase() === relay)?.args.from
  const source = (from: string) => {
    if (lender && from === ZERO) return lender
    if (payer && from.toLowerCase() === relay) return String(payer)
    return from
  }
  return transfers
    .filter((e) => !(collector && String(e.args.from).toLowerCase() === collector && String(e.args.to) === ZERO))
    .filter((e) => !(relay && String(e.args.to).toLowerCase() === relay))
    .map((e) => ({ from: source(String(e.args.from)), to: String(e.args.to), amount: BigInt(String(e.args.value)), channel: line.channel }))
}

// The movement a refused line would have made, for the bank map to play up to the refusal. Lines recorded
// before attempts were kept have none.
export function attempted(line: Line): Movement | undefined {
  const a = line.attempt
  return line.kind === 'refused' && a ? { from: a.from, to: a.to, amount: BigInt(a.amount), channel: line.channel } : undefined
}

export const ZERO = '0x0000000000000000000000000000000000000000'

export type Holder = 'Another bank' | 'Cash' | 'ATM' | 'Branch' | 'Post office' | 'Lending office' | 'Savings' | 'Head office' | 'Reserve vault'

// Where a movement's side sits when it is not a customer: money made or destroyed came from or went to
// another bank or cash, and money the bank holds waits at the ATM, the branch or the post office.
export function holder(d: Deployment, address: string, other: string, channel: string): Holder | undefined {
  const a = address.toLowerCase()
  if (a === ZERO) return channel === 'partner' || other.toLowerCase() === d.contracts.payments?.toLowerCase() ? 'Another bank' : 'Cash'
  if (a === d.contracts.cash?.toLowerCase()) return 'ATM'
  if (a === d.contracts.assisted?.toLowerCase()) return 'Branch'
  if (a === d.contracts.payments?.toLowerCase()) return 'Post office'
  if (a === d.contracts.loans?.toLowerCase()) return 'Lending office'
  if (a === d.contracts.savings?.toLowerCase()) return 'Savings'
  if (a === d.contracts.ledger?.toLowerCase()) return 'Head office'
  if (a === d.contracts.reserve?.toLowerCase()) return 'Reserve vault'
  return undefined
}

export interface Entry {
  from: string
  to: string
  amount: string
  // Each side's colour by what it does, when the caller gives one.
  fromTone?: Tone
  toTone?: Tone
}

type Toner = (address: string, other: string, channel: string) => Tone | undefined

// The money a line moved as a passbook shows it: who paid whom, and how much.
export function passbook(line: Line, d: Deployment, name: (address: string) => string, tone?: Toner): Entry[] {
  const party = (address: string, other: string) => holder(d, address, other, line.channel) ?? capitalise(name(address))
  return movements(line).map((m) => ({
    from: party(m.from, m.to),
    to: party(m.to, m.from),
    amount: hkd(m.amount),
    fromTone: tone?.(m.from, m.to, line.channel),
    toTone: tone?.(m.to, m.from, line.channel),
  }))
}

export interface IncomeStatement {
  interest: bigint
  // Paid into savings as each business day closes.
  savingsInterest: bigint
  // The loss allowance charged to equity, less what was released, and write-offs beyond the allowance.
  lossCharges: bigint
  net: bigint
}

// Income and losses as the lending guard names its entries: interest as each instalment is collected,
// and the allowance moving and write-offs as loans change stage; and the savings interest the vault pays
// as each day closes. See docs/plan.md open questions 28 and 29.
export function incomeStatement(lines: Line[]): IncomeStatement {
  let interest = 0n
  let savingsInterest = 0n
  let lossCharges = 0n
  const big = (v: unknown) => BigInt(String(v))
  for (const line of lines)
    for (const e of line.events) {
      if (e.contract === 'Savings' && e.name === 'InterestPaid') savingsInterest += big(e.args.amount)
      if (e.contract !== 'LendingGuard') continue
      switch (e.name) {
        case 'InstalmentPosted':
          interest += big(e.args.interest)
          break
        // A loan's performing allowance is charged as it is drawn.
        case 'DrawnWithinRatios':
          lossCharges += big(e.args.allowance)
          break
        case 'AllowanceMoved':
          lossCharges += big(e.args.change)
          break
        case 'WriteOffPosted':
          lossCharges += big(e.args.shortfall)
          break
      }
    }
  return { interest, savingsInterest, lossCharges, net: interest - savingsInterest - lossCharges }
}
