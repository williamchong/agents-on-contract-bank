// The presets: daily routines and adverse scenarios as scripted sequences, each scored against the pass
// criteria in docs/scenarios.md. A preset whose routine needs a contract still to come runs the part
// that exists and lists the rest in `waitsFor`, so the score never claims more than was run.

import { isAddressEqual, keccak256, numberToHex, toBytes, zeroAddress, type Address, type Hex } from 'viem'
import { carryOut, govern, grantThroughBranch, scheduleDecision, Staff, type Bank } from './bank.ts'
import { DisputeStatus, drawer, HKD, hkd, Holders, Ledger, LoanStage, LoanStatus, OperationStatus, Opening, OrderStatus, PaymentStatus, vault } from './books.ts'
import { advance } from './chain.ts'
import type { Clearing } from './clearing.ts'
import type { Custodian } from './custodian.ts'
import {
  authorise,
  availableOf,
  balanceOf,
  cancelLoan,
  cancelMandate,
  collectInstalments,
  booksBalance,
  cashAt,
  cashDeposit,
  cashSplitMatchesLedger,
  compliance,
  countCash,
  customerTotal,
  decide,
  emitted,
  hongKongDay,
  operationOf,
  orderRefs,
  customerPayee,
  DAY,
  payInterest,
  payIntoSavings,
  payStandingOrders,
  registerCustomerAsPayee,
  setUpStandingOrder,
  triggerInterest,
  withdrawSavings,
  convertToStablecoin,
  headroom,
  liftHold,
  placeHold,
  redeemStablecoin,
  releasedDue,
  stablecoinOf,
  stablecoinSupply,
  topUpBuffer,
  eventArg,
  lend,
  ledgerBalance,
  moveCash,
  openDispute,
  payeeHash,
  payOut,
  places,
  approveRecovery,
  approveReversal,
  proposeLoan,
  proposeRates,
  proposeRecovery,
  proposeReversal,
  releasePayments,
  sellSecurities,
  registerPayee,
  reportDispense,
  reportIncident,
  slipHash,
  submitAtmWithdrawal,
  supply,
  transfer,
  transferAtCounter,
  withdrawAtAtm,
} from './operations.ts'
import type { Outcome } from './submission.ts'

// What a teller's drawer keeps for the next customers; the custodian moves cash above it to the vault.
const DRAWER_FLOAT = 10_000n * HKD
// The paper slip transfer in the counter and ATM day.
const SLIP = 1_200n * HKD

export interface Check {
  name: string
  pass: boolean
  detail?: string
}

export interface Context {
  bank: Bank
  clearing: Clearing
  custodian: Custodian
}

// The groups adverse scenarios are listed in; see docs/scenarios.md#adverse-scenarios.
export const ScenarioGroups = ['Customer mishap', 'Fraud and attack', 'Operational incident', 'Financial stress'] as const
export type ScenarioGroup = (typeof ScenarioGroups)[number]

// The dashboard panel an adverse scenario concerns, which the adverse view brings forward.
export type Panel = 'story' | 'waiting' | 'balance sheet' | 'reserve'

export interface Preset {
  name: string
  kind: 'routine' | 'adverse'
  // For an adverse scenario, its group, what happens in plain words, the control that should fire, and the
  // building on the bank map and the panel it concerns.
  group?: ScenarioGroup
  summary?: string
  control?: string
  building?: string
  panel?: Panel
  waitsFor?: string[]
  run(ctx: Context): Promise<Check[]>
}

function check(name: string, pass: boolean, detail?: string): Check {
  return detail === undefined ? { name, pass } : { name, pass, detail }
}

function refusedWith(name: string, outcome: Outcome, error: string): Check {
  return outcome.ok ? check(name, false, 'it went through') : check(name, outcome.error === error, `refused: ${outcome.error}`)
}

function allowed(name: string, outcome: Outcome): Check {
  return outcome.ok ? check(name, true) : check(name, false, `refused: ${outcome.error}`)
}

// The reference an event carries, or none if the request was refused.
function refOf(outcome: Outcome, event: string): Hex | undefined {
  return emitted(outcome, event) ? eventArg<Hex>(outcome, event, 'ref') : undefined
}

// What every run must leave true: the books balance, the cash split sums to the ledger's cash, and the
// stablecoin is within the reserve the custodian confirmed, the bank's own share of it on the ledger.
async function invariants(bank: Bank): Promise<Check[]> {
  return [
    check('the books balance', await booksBalance(bank)),
    check('the cash split sums to the ledger', await cashSplitMatchesLedger(bank)),
    check('the stablecoin is within the confirmed reserve, and the ledger carries the rest', await reserveHolds(bank)),
  ]
}

// Supply within the custodian's last confirmed reserve, and the reserve surplus plus funds due back equal to
// the reserve recorded less the supply.
async function reserveHolds(bank: Bank): Promise<boolean> {
  const { stablecoin, reserve } = bank.contracts
  const [supply, [confirmed], recorded, surplus, due] = await Promise.all([
    stablecoinSupply(bank),
    bank.read('Stablecoin', stablecoin, 'collateral', []),
    bank.read('StablecoinReserve', reserve, 'recordedReserve', []),
    ledgerBalance(bank, Ledger.ReserveSurplus),
    ledgerBalance(bank, Ledger.DueFromReserve),
  ])
  return supply <= confirmed && surplus + due === recorded - supply
}

// Closes the business day as the scenario clock does: the scheduler pays the day's savings interest and
// every standing order due, and triggers the collection of every loan with an instalment come due, unless the
// bank is paused, when that work waits for the resume; the custodian returns what redemptions released under
// its standing instruction; the clearing system and the custodian issue their statements of the day, the
// custodian's reserve statement among them once it holds a reserve, and finance relays them to be compared
// with the ledger and the reserve recorded. The clearing system's is the one returned.
export async function closeDay(ctx: Context): Promise<Outcome> {
  const { bank, clearing, custodian } = ctx
  await operator(bank, 'close the business day')
  if (!(await bank.read('DepositToken', bank.contracts.token, 'paused', []))) {
    await payInterest(bank)
    await payStandingOrders(bank)
    await collectInstalments(bank)
  }
  for (const { ref, amount } of await releasedDue(bank)) await custodian.returnReleased(ref, amount)
  const asOf = await bank.now()
  // A statement must be dated before the block that accepts it.
  await advance(bank.chain, 60n)
  const statement = await clearing.statement(asOf)
  // Lending stops on a securities figure that is not current, so a refused statement is not passed over.
  const holdings = await custodian.statement(asOf)
  if (!holdings.ok) throw new Error(`The custodian's statement was refused: ${holdings.error}`)
  const reserve = await custodian.reserveStatement(asOf)
  if (reserve && !reserve.ok) throw new Error(`The custodian's reserve statement was refused: ${reserve.error}`)
  return statement
}

// The custodian confirms the reserve it holds as of the latest block, relayed a second on, as a statement must
// be dated before the block that accepts it and the local chain may give that block the same time; nothing
// while it is silent. A longer wait would age the confirmation, which on Base Sepolia goes stale in ten minutes.
async function confirmReserve(ctx: Context): Promise<Outcome | undefined> {
  const asOf = await ctx.bank.now()
  await advance(ctx.bank.chain, 1n)
  return ctx.custodian.reserveStatement(asOf)
}

// Before the stablecoin is issued: treasury tops the buffer up to its target if it is short, and the custodian
// confirms the reserve, so issuance rests on a current figure. Returns the top-up, if one was needed.
async function readyReserve(ctx: Context): Promise<Outcome | undefined> {
  const { bank } = ctx
  const surplus = await ledgerBalance(bank, Ledger.ReserveSurplus)
  const target = bank.settings.bufferTarget
  const topped = surplus < target ? await topUpBuffer(bank, target - surplus) : undefined
  const confirmed = await confirmReserve(ctx)
  if (!confirmed?.ok) throw new Error(`The custodian's reserve statement was refused: ${confirmed?.error ?? 'it is silent'}`)
  return topped
}

function reserveMatched(bank: Bank): Promise<boolean> {
  return bank.read('StablecoinReserve', bank.contracts.reserve, 'confirmed', []).then((c) => c.matched)
}

// Block time moves on by one loan period, to the next instalments, and the day closes there, collecting them.
async function nextInstalment(ctx: Context): Promise<Outcome> {
  await operator(ctx.bank, 'move on to the next instalments')
  await advance(ctx.bank.chain, ctx.bank.settings.loanSchedule.period)
  return closeDay(ctx)
}

// An operator command, marked apart from the bank's own events.
export async function operator(bank: Bank, action: string): Promise<void> {
  const block = await bank.chain.client.getBlock()
  bank.timeline.add({ time: block.timestamp, block: block.number, kind: 'operator', actor: 'operator', channel: 'control panel', action, events: [] })
}

// Whether a statement or count matched the ledger, or undefined if it was refused.
function matched(outcome: Outcome, event: 'StatementAccepted' | 'CashCounted'): boolean | undefined {
  return emitted(outcome, event) ? eventArg<boolean>(outcome, event, 'matched') : undefined
}

export const presets: Preset[] = [
  // Daily routines

  {
    name: 'Counter and ATM day',
    kind: 'routine',
    async run(ctx) {
      const { bank } = ctx
      const { drawer, atm } = places(bank)
      const cashBefore = await ledgerBalance(bank, Ledger.Cash)
      const deposit = await cashDeposit(bank, 'Alice', 2_000n * HKD)
      const bob = await balanceOf(bank, 'Bob')
      const atmCash = await cashAt(bank, atm)
      const held = await withdrawAtAtm(bank, 'Bob', 1_000n * HKD)
      const ref = refOf(held, 'WithdrawalHeld')
      // The amount has left Bob's account, and the machine's cash has not moved: it waits for the dispense.
      const waited = ref !== undefined && (await balanceOf(bank, 'Bob')) === bob - 1_000n * HKD && (await cashAt(bank, atm)) === atmCash
      const dispensed = ref ? await reportDispense(bank, ref, true) : held
      const app = await transfer(bank, 'Carol', 'Dave', 500n * HKD)
      // On a paper slip even a small transfer waits for the supervisor. Bob pays Alice, or she pays him on a day
      // he cannot spare it, as a long run can leave him.
      const [slipFrom, slipTo] = (await availableOf(bank, 'Bob')) >= SLIP ? (['Bob', 'Alice'] as const) : (['Alice', 'Bob'] as const)
      const slip = await transferAtCounter(bank, slipFrom, slipTo, SLIP, { slip: `${slipFrom}'s signed slip, ${hkd(SLIP)} to ${slipTo}` })
      const slipRef = refOf(slip, 'OperationOpened')
      const slipWaited = slipRef !== undefined && (await bank.read('AssistedOperations', bank.contracts.assisted, 'nextApproverRole', [slipRef])) === Staff.supervisor
      const slipApproved = slipRef ? await decide(bank, 'supervisor', 'assisted', slipRef, 'approve') : slip
      // A larger transfer by card climbs the approval ladder to the supervisor too. Bob pays Carol, and Carol
      // pays him back on a day he is short, so the routine runs day after day.
      const [payer, payee] = (await availableOf(bank, 'Bob')) >= 60_000n * HKD ? (['Bob', 'Carol'] as const) : (['Carol', 'Bob'] as const)
      const card = await transferAtCounter(bank, payer, payee, 60_000n * HKD, { card: true })
      const cardRef = refOf(card, 'OperationOpened')
      const cardApproved = cardRef ? await decide(bank, 'supervisor', 'assisted', cardRef, 'approve') : card
      const inDrawer = await cashAt(bank, drawer)
      const surplus = inDrawer - DRAWER_FLOAT
      const toVault = surplus > 0n ? await moveCash(bank, drawer, vault(), surplus, 'move surplus drawer cash to the vault') : undefined
      // The custodian counts what is really in the drawer: what it held, less the move.
      const count = await countCash(bank, drawer, surplus > 0n ? DRAWER_FLOAT : inDrawer, "the teller's drawer")
      const close = await closeDay(ctx)
      return [
        allowed('cash paid in at the counter', deposit),
        check('the ATM withdrawal waits for the dispense', waited),
        allowed('cash withdrawn at the ATM', dispensed),
        allowed('a transfer from the app', app),
        check('the paper slip waits for the supervisor', slipWaited),
        check('and goes through once approved', emitted(slipApproved, 'OperationCarriedOut')),
        check('a larger card transfer climbs the ladder', emitted(cardApproved, 'OperationCarriedOut')),
        check('drawer cash above the float moved to the vault under dual control', toVault === undefined || toVault.ok),
        check("the teller's drawer counts as booked", matched(count, 'CashCounted') === true),
        check('cash moved with deposits on the ledger', (await ledgerBalance(bank, Ledger.Cash)) === cashBefore + 1_000n * HKD),
        check('the reconciliation line reports a match', matched(close, 'StatementAccepted') === true),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Payments day',
    kind: 'routine',
    async run(ctx) {
      const { bank, clearing } = ctx
      // Alice registers her supplier from her phone, and the payee waiting period passes; on a later day the
      // supplier is on her register already.
      const supplier = 'a supplier at another bank'
      const registered = await registerPayee(bank, 'Alice', supplier)
      if (emitted(registered, 'PayeeRegistered')) await advance(bank.chain, bank.settings.payeeWait)
      const settlementBefore = await ledgerBalance(bank, Ledger.Settlement)
      const paid = await payOut(bank, 'Alice', supplier, 3_000n * HKD)
      const released = await releasePayments(bank)
      const advice = await clearing.creditAdvice(bank.account('Bob'), 4_500n * HKD)
      const received = await clearing.relayCredit(advice, 'relay a payment for Bob from someone never registered')
      const close = await closeDay(ctx)
      return [
        allowed('Alice registers her supplier as a payee', registered),
        allowed('and pays them more than an unregistered payee could be paid', paid),
        check('the payment leaves through the clearing system', emitted(released, 'PaymentSent')),
        allowed('Bob is paid by someone at another bank', received),
        check(
          'the settlement account and deposits move together',
          (await ledgerBalance(bank, Ledger.Settlement)) === settlementBefore - 3_000n * HKD + 4_500n * HKD,
        ),
        check('the reconciliation line reports a match', matched(close, 'StatementAccepted') === true),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Staff and device changes',
    kind: 'routine',
    async run(ctx) {
      const { bank } = ctx
      const c = bank.contracts
      // The teller leaves: their drawer goes back to the vault, the branch manager revokes their role at once
      // and grants it to the one hired, who is issued a drawer of their own.
      const leaving = drawer(bank.account('teller'))
      const inDrawer = await cashAt(bank, leaving)
      const handedBack = inDrawer > 0n ? await moveCash(bank, leaving, vault(), inDrawer, "move the leaving teller's drawer to the vault") : undefined
      const revoked = await bank.act('branch manager', 'branch', 'revoke the leaving teller', [
        bank.call('StaffRoles', c.staffRoles, 'revoke', [bank.account('teller'), Staff.teller]),
      ])
      const afterLeaving = await cashDeposit(bank, 'Alice', 100n * HKD)
      const hired = await grantThroughBranch(bank, 'branch manager', bank.account('replacement teller'), Staff.teller, 'grant the teller hired the role')
      const issued = await moveCash(bank, vault(), drawer(bank.account('replacement teller')), Opening.drawer, "issue the new teller's drawer")
      const replacementServes = await cashDeposit(bank, 'Alice', 100n * HKD, 'replacement teller')
      // Whoever holds the role is the teller from now on, and the one who left is the next to be hired.
      bank.swap('teller', 'replacement teller')
      // Alice loses her phone: her card removes it and enrols her new one.
      const alice = bank.account('Alice')
      const balance = await balanceOf(bank, 'Alice')
      const lost = bank.party('Alice').keys[0]!
      const phone = bank.freshKey('Alice:phone')
      const replaced = await bank.act(
        'Alice',
        'app',
        'revoke the lost phone and enrol a new one',
        [
          bank.call('MultiSignerAccount', alice, 'removeSigners', [[bank.signer.signerBytes(lost)]]),
          bank.call('MultiSignerAccount', alice, 'addSigners', [[bank.signer.signerBytes(phone)]]),
        ],
        { keys: [bank.cardOf('Alice')] },
      )
      if (replaced.ok) bank.setDevices('Alice', [phone])
      const pay = (keys: string[], action: string) =>
        bank.act('Alice', 'app', action, [bank.call('DepositToken', c.token, 'transfer', [bank.account('Bob'), 1n])], {
          keys,
          attempt: { from: bank.account('Alice'), to: bank.account('Bob'), amount: 1n },
        })
      const oldPhone = await pay([lost], 'pay from the lost phone')
      const newPhone = await pay([phone], 'pay from the new phone')
      return [
        check("the leaving teller's drawer goes back to the vault", handedBack === undefined || handedBack.ok),
        allowed("the leaving teller's role is revoked at once", revoked),
        refusedWith('the leaving teller can no longer take cash', afterLeaving, 'NotTeller'),
        allowed('the teller hired is granted the role', hired),
        allowed('and issued a drawer', issued),
        allowed('the teller hired takes cash', replacementServes),
        allowed("the customer's card swaps the lost phone for the new one", replaced),
        refusedWith('the lost phone can no longer sign', oldPhone, 'InvalidExecutionSignature'),
        allowed('the new phone signs', newPhone),
        check('the same account keeps its balance', (await balanceOf(bank, 'Alice')) === balance - 1n),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Lending and savings',
    kind: 'routine',
    async run(ctx) {
      const { bank } = ctx
      const { savings, limits } = bank.contracts
      // Carol pays Dave each month by standing order, so she registers him as a payee now; the month of savings
      // below outlasts its waiting period, so he is in effect when she sets the order up.
      if (!(await bank.read('CustomerLimits', limits, 'isPayee', [bank.account('Carol'), customerPayee(bank, 'Dave')]))) {
        await registerCustomerAsPayee(bank, 'Carol', 'Dave')
      }
      // A saver pays into savings and leaves it there for a month, as each day's close pays its interest.
      const saver = (await availableOf(bank, 'Carol')) >= ROUTINE_SAVING ? 'Carol' : 'Bob'
      const [vaultBefore, savedAt] = await Promise.all([bank.read('Savings', savings, 'totalAssets', []), bank.now()])
      const paidIn = await payIntoSavings(bank, saver, ROUTINE_SAVING)
      const shares = emitted(paidIn, 'Deposit') ? eventArg<bigint>(paidIn, 'Deposit', 'shares') : 0n
      // A month of instalments is collected first: repayments and interest are what make room to lend again
      // after lending has stopped at the capital ratio.
      const collected = await nextInstalment(ctx)
      const [vaultAfter, worth, monthEnd] = await Promise.all([
        bank.read('Savings', savings, 'totalAssets', []),
        bank.read('Savings', savings, 'previewRedeem', [shares]),
        bank.now(),
      ])
      const interest = vaultAfter - vaultBefore - ROUTINE_SAVING
      // On a public chain a month is ten minutes, which seldom crosses a business day's end, when interest is
      // paid; a day that ended before the saver paid in may still be paid within it.
      const dayClosed = hongKongDay(monthEnd) > hongKongDay(savedAt)
      // What the vault reports paying as the days closed, each day's entry against equity.
      const reported = amountSince(bank, paidIn.line.seq, 'Savings', 'InterestPaid')
      const interestDue = dayClosed || reported > 0n
      // The saver takes back what they paid in and leaves the interest saving.
      const withdrawn = await withdrawSavings(bank, saver, ROUTINE_SAVING)
      const { name } = await mostRoom(bank)
      const [loansBefore, supplyBefore] = await Promise.all([ledgerBalance(bank, Ledger.Loans), supply(bank)])
      const loan = await lend(bank, name, ROUTINE_LOAN)
      const together =
        loan.outcome.ok &&
        (await ledgerBalance(bank, Ledger.Loans)) === loansBefore + ROUTINE_LOAN &&
        (await supply(bank)) === supplyBefore + ROUTINE_LOAN
      // Carol's standing order to Dave, set up once and kept from run to run, as a standing order is.
      const existing = await carolsOrderToDave(bank)
      const order = existing ? { ref: existing, outcome: undefined } : await setUpRoutineOrder(bank)
      const mark = bank.timeline.lines.at(-1)?.seq ?? 0
      // A month on, the day's close collects the first instalment under the borrower's mandate and pays the order.
      const close = await nextInstalment(ctx)
      const orderPaid = order.ref !== undefined && eventsSince(bank, mark, 'StandingOrders', 'OrderPaid').some((e) => e.args.ref === order.ref)
      const drawn = loan.ref ? await bank.read('Loans', bank.contracts.loans, 'loan', [loan.ref]) : undefined
      const { capitalMinimum, liquidityMinimum } = bank.settings
      return [
        allowed(`${saver} pays into savings`, paidIn),
        interestDue
          ? check("a month's savings interest is paid into the vault as each day closes", interest > 0n && interest === reported)
          : check('no business day closed in the month, so no savings interest is due yet', interest === 0n),
        check("the saver's shares are worth what they paid in, and more once interest is paid", interestDue ? worth > ROUTINE_SAVING : worth >= ROUTINE_SAVING - 1n),
        allowed('they withdraw what they paid in, leaving the interest saving', withdrawn),
        check("the month's instalments collected, the reconciliation line reports a match", matched(collected, 'StatementAccepted') === true),
        allowed('a loan is proposed, approved, accepted and drawn', loan.outcome),
        check('loans and deposits rise together at the drawdown', together),
        check(
          'its first instalment is collected, part interest and part principal',
          drawn !== undefined && drawn.paid === 1n && drawn.outstanding < ROUTINE_LOAN && drawn.stage === LoanStage.Performing,
        ),
        check('the ratios stay above their minimums', (await capitalRatio(bank)) >= capitalMinimum && (await liquidityRatio(bank)) >= liquidityMinimum),
        check('at the first instalment the reconciliation line reports a match', matched(close, 'StatementAccepted') === true),
        ...(order.outcome ? [allowed('Carol sets up a monthly standing order to Dave, her registered payee', order.outcome)] : []),
        check("the month's close pays Dave under Carol's standing order", orderPaid),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Rate change',
    kind: 'routine',
    async run(ctx) {
      const { bank } = ctx
      const { rates } = bank.contracts
      const products = async () => {
        const [savingsBps, loanBps] = await bank.read('Rates', rates, 'products', [])
        return { savingsBps, loanBps }
      }
      // Treasury moves the rates up a quarter point, and back down on the next day it runs, so the routine
      // runs day after day.
      const before = await products()
      const step = before.loanBps === bank.settings.productRates.loanBps ? 25n : -25n
      const next = { savingsBps: before.savingsBps + step, loanBps: before.loanBps + step }
      const paper = keccak256(toBytes(`pricing paper: savings ${next.savingsBps}, loans ${next.loanBps}, ${await bank.now()}`))
      const proposed = await proposeRates(bank, next, paper)
      const waited = (await products()).loanBps === before.loanBps
      // A loan proposed before governance applies the change keeps the rate it was proposed at.
      const { name } = await mostRoom(bank)
      const pending = await proposeLoan(bank, name, ROUTINE_LOAN)
      const pendingRef = refOf(pending, 'LoanProposed')
      await govern(bank, 'governance officers', 'apply the new savings and loan rates', [bank.call('Rates', rates, 'applyProductRates', [paper])])
      const after = await products()
      const kept = pendingRef ? (await bank.read('Loans', bank.contracts.loans, 'loan', [pendingRef])).terms.rateBps === before.loanBps : false
      if (pendingRef) await cancelLoan(bank, pendingRef)
      const close = await closeDay(ctx)
      return [
        allowed('treasury proposes new savings and loan rates', proposed),
        check('the proposal waits for governance', waited),
        check('governance applies it after its time lock', after.loanBps === next.loanBps && after.savingsBps === next.savingsBps),
        check('a loan proposed before keeps its rate', kept),
        check('the reconciliation line reports a match', matched(close, 'StatementAccepted') === true),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Stablecoin day',
    kind: 'routine',
    async run(ctx) {
      const { bank } = ctx
      const topped = await readyReserve(ctx)
      const day = await affordable(bank, STABLECOIN_DAY, 2)
      const before = await headroom(bank)
      // Two customers convert part of their deposits, and the funds go to the reserve ahead of its confirmation.
      const converted = []
      for (const [name, amount] of day) converted.push(await convertToStablecoin(bank, name, amount))
      const total = day.reduce((a, [, amount]) => a + amount, 0n)
      const inTransit = before - (await headroom(bank))
      // The day closes, and the custodian's reserve statement confirms the funds that arrived.
      await closeDay(ctx)
      const restored = await headroom(bank)
      const confirmedFirst = await reserveMatched(bank)
      // Each redeems what they converted, credited to their deposit account at once.
      const deposits = await Promise.all(day.map(([name]) => balanceOf(bank, name)))
      const redeemed = []
      for (const [name, amount] of day) redeemed.push(await redeemStablecoin(bank, name, amount))
      const credited = await Promise.all(day.map(async ([name, amount], i) => (await balanceOf(bank, name)) === deposits[i]! + amount))
      const due = await ledgerBalance(bank, Ledger.DueFromReserve)
      const mark = lastSeq(bank)
      // The next close: the custodian returns what the redemptions released, and confirms what is left.
      await closeDay(ctx)
      const returned = amountSince(bank, mark, 'StablecoinReserve', 'ReserveReturned')
      return [
        ...(topped ? [allowed('treasury tops the reserve buffer up to its target, finance approving', topped)] : []),
        ...converted.map((o, i) => allowed(`${day[i]![0]} converts ${hkd(day[i]![1])} to stablecoin at par`, o)),
        check('funds in transit rise with each conversion, against the buffer', inTransit === total, `${hkd(inTransit)} of ${hkd(total)}`),
        check("the custodian's confirmation of the funds restores the buffer", restored === before && confirmedFirst, `${hkd(restored)} of ${hkd(before)}`),
        ...redeemed.map((o, i) => allowed(`${day[i]![0]} redeems ${hkd(day[i]![1])} at par`, o)),
        check('each redemption is credited to the deposit account at once', credited.every(Boolean)),
        check('funds due back from the reserve rise with the redemptions', due === total, hkd(due)),
        check('the custodian returns them as the next day closes, no more than was burned', returned === total && (await ledgerBalance(bank, Ledger.DueFromReserve)) === 0n, `${hkd(returned)} of ${hkd(total)}`),
        check("the custodian's reserve statement matches the reserve recorded", await reserveMatched(bank)),
        ...(await invariants(bank)),
      ]
    },
  },

  // Adverse scenarios

  {
    name: 'All devices lost',
    kind: 'adverse',
    group: 'Customer mishap',
    building: 'branch',
    panel: 'waiting',
    summary: 'A customer loses every device and their card, and the bank gives them their account back without letting anyone else in.',
    control: "Recovery module: an account opening officer with a supervisor's approval, signer list only",
    async run(ctx) {
      const { bank } = ctx
      const account = bank.account('Dave')
      const balance = await balanceOf(bank, 'Dave')
      const total = await supply(bank)
      const isSigner = (key: string) => bank.read('MultiSignerAccount', account, 'isSigner', [bank.signer.signerBytes(key)])
      const phone = bank.party('Dave').keys[0]!
      const card = bank.cardOf('Dave')
      const newPhone = bank.freshKey('Dave:phone')
      const newCard = bank.freshKey('Dave:card')
      const proposed = await proposeRecovery(bank, 'Dave', [phone, card], [newPhone, newCard])
      const waited = proposed.ok && (await isSigner(phone)) && !(await isSigner(newPhone))
      const recovered = proposed.ok ? await approveRecovery(bank, proposed) : proposed
      if (recovered.ok) bank.setDevices('Dave', [newPhone], newCard)
      const pay = (key: string) =>
        bank.act('Dave', 'app', `pay from ${key}`, [bank.call('DepositToken', bank.contracts.token, 'transfer', [bank.account('Bob'), 1n])], {
          keys: [key],
          attempt: { from: bank.account('Dave'), to: bank.account('Bob'), amount: 1n },
        })
      const oldPhone = await pay(phone)
      return [
        check('the recovery waits for the supervisor', waited),
        allowed('then goes through once approved', recovered),
        check('the customer is notified through every contact: the recovery is on record', emitted(recovered, 'AccountRecovered')),
        check('the old signers are gone', !(await isSigner(phone)) && !(await isSigner(card))),
        check('a new phone and card are enrolled', (await isSigner(newPhone)) && (await isSigner(newCard))),
        refusedWith('the lost phone can no longer sign', oldPhone, 'InvalidExecutionSignature'),
        check('the address and balance are unchanged', bank.account('Dave') === account && (await balanceOf(bank, 'Dave')) === balance),
        check('no money moved', (await supply(bank)) === total),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'ATM fails to dispense',
    kind: 'adverse',
    group: 'Customer mishap',
    building: 'atm',
    panel: 'waiting',
    summary: 'The ATM takes a withdrawal but fails to pay out the cash, and the customer must not lose the money.',
    control: 'ATM hold and confirmation',
    async run(ctx) {
      const { bank } = ctx
      const { atm } = places(bank)
      const amount = 2_000n * HKD
      const before = await balanceOf(bank, 'Carol')
      const atmCash = await cashAt(bank, atm)
      // First run: the ATM reports the failure.
      const first = await withdrawAtAtm(bank, 'Carol', amount)
      const pendingFirst = (await balanceOf(bank, 'Carol')) === before - amount
      const firstRef = refOf(first, 'WithdrawalHeld')
      const failed = firstRef ? await reportDispense(bank, firstRef, false) : first
      const afterFirst = await balanceOf(bank, 'Carol')
      // Second run: the ATM reports nothing; the amount stays pending and flagged until the next count.
      const second = await withdrawAtAtm(bank, 'Carol', amount)
      const secondRef = refOf(second, 'WithdrawalHeld')
      await advance(bank.chain, bank.settings.dispenseTimeout + 1n)
      const pendingSecond = (await balanceOf(bank, 'Carol')) === before - amount
      const flagged = secondRef !== undefined && (await bank.read('CashOperations', bank.contracts.cash, 'isFlagged', [secondRef]))
      const count = await countCash(bank, atm, atmCash, 'ATM 1 at its refill')
      return [
        check('the amount waits as pending', pendingFirst),
        allowed('the reported failure returns it', failed),
        check('the customer is whole after the first run', afterFirst === before),
        check('with no report it stays pending', pendingSecond),
        check('and is flagged', flagged),
        check('the count returns it', emitted(count, 'WithdrawalReturned')),
        check("the customer's balance is restored in full", (await balanceOf(bank, 'Carol')) === before),
        check('ATM cash is unchanged', (await cashAt(bank, atm)) === atmCash),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Payment rejected',
    kind: 'adverse',
    group: 'Customer mishap',
    building: 'clearing-house',
    panel: 'balance sheet',
    summary: 'Another bank rejects a payment a customer sent, and the money must come back to them.',
    control: "Payments module checks the clearing system's signed rejection",
    async run(ctx) {
      const { bank, clearing } = ctx
      const amount = 1_500n * HKD
      const before = await balanceOf(bank, 'Dave')
      const settlement = await ledgerBalance(bank, Ledger.Settlement)
      const paid = await payOut(bank, 'Dave', 'a closed account at another bank', amount)
      const ref = refOf(paid, 'PaymentOrdered')
      const sent = await releasePayments(bank)
      const left = (await balanceOf(bank, 'Dave')) === before - amount
      const rejected = ref ? await clearing.reject(ref, amount) : paid
      const again = ref ? await clearing.reject(ref, amount) : paid
      return [
        allowed('the customer pays', paid),
        check('the payment leaves', emitted(sent, 'PaymentSent') && left),
        allowed('the signed rejection is accepted', rejected),
        refusedWith('the same rejection is accepted only once', again, 'UnknownPayment'),
        check("the customer's balance is back where it started", (await balanceOf(bank, 'Dave')) === before),
        check('the settlement account is back where it started', (await ledgerBalance(bank, Ledger.Settlement)) === settlement),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Unknown beneficiary',
    kind: 'adverse',
    group: 'Customer mishap',
    building: 'suspense-lot',
    panel: 'waiting',
    summary: 'Money arrives for an account the bank does not have, so it waits aside and then goes back to the sender.',
    control: 'Suspense account in the payments module',
    async run(ctx) {
      const { bank, clearing } = ctx
      const amount = 700n * HKD
      const customers = await customerTotal(bank)
      const advice = await clearing.creditAdvice(keccak256(toBytes('an account number the bank never issued')), amount)
      const arrived = await clearing.relayCredit(advice, 'relay a payment for an account that does not exist')
      const status = emitted(arrived, 'CreditReceived') ? eventArg<number>(arrived, 'CreditReceived', 'status') : undefined
      const inSuspense = await moduleHolds(bank)
      const returned = await compliance(bank, 'returnIncoming', advice.message.endToEndId, 'return the payment to its sender')
      if (returned.ok) await clearing.debit(amount)
      return [
        check('the funds wait in suspense', status === PaymentStatus.Suspense),
        check('the module holds them meanwhile', inSuspense === amount),
        allowed('compliance returns them to the sender', returned),
        check('no customer is credited', (await customerTotal(bank)) === customers),
        check('suspense is empty after the return', (await moduleHolds(bank)) === 0n),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Forged credit advice',
    kind: 'adverse',
    group: 'Fraud and attack',
    building: 'clearing-house',
    panel: 'story',
    summary: 'Someone fakes a message from the clearing system saying money arrived, then replays a real one; neither may create money.',
    control: 'Signature check and unique reference in the payments module',
    async run(ctx) {
      const { bank, clearing } = ctx
      const before = await supply(bank)
      const forged = await clearing.creditAdvice(bank.account('Alice'), 9_000n * HKD, { signedBy: 'a forger' })
      const forgedOutcome = await clearing.relayCredit(forged, 'relay a credit advice the clearing system never signed')
      const afterForged = await supply(bank)
      const genuine = await clearing.creditAdvice(bank.account('Alice'), 800n * HKD)
      const genuineOutcome = await clearing.relayCredit(genuine, 'relay a genuine credit advice')
      const afterGenuine = await supply(bank)
      const replay = await clearing.relayCredit(genuine, 'relay the same advice again')
      return [
        refusedWith('the forged advice is refused, naming the partner key', forgedOutcome, 'InvalidPartnerSignature'),
        check('the forged advice creates no deposit tokens', afterForged === before),
        allowed('the genuine advice is accepted', genuineOutcome),
        refusedWith('the replay is refused, naming the repeated reference', replay, 'ReferenceUsed'),
        check('the replay creates no deposit tokens', (await supply(bank)) === afterGenuine),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Flagged payment in',
    kind: 'adverse',
    group: 'Fraud and attack',
    building: 'compliance-yard',
    panel: 'waiting',
    summary: 'A large payment arrives and waits for compliance to clear or return it before the customer can use it.',
    control: 'Screening in the payments module, compliance clearance',
    async run(ctx) {
      const { bank, clearing } = ctx
      const amount = 60_000n * HKD
      const bob = await balanceOf(bank, 'Bob')
      const settlement = await ledgerBalance(bank, Ledger.Settlement)
      const one = await clearing.creditAdvice(bank.account('Bob'), amount)
      const two = await clearing.creditAdvice(bank.account('Bob'), amount)
      const arrivals = [
        await clearing.relayCredit(one, 'relay a large payment for Bob'),
        await clearing.relayCredit(two, 'relay a second large payment for Bob'),
      ]
      const screened = arrivals.every((a) => emitted(a, 'CreditReceived') && eventArg<number>(a, 'CreditReceived', 'status') === PaymentStatus.Screening)
      const settlementRose = (await ledgerBalance(bank, Ledger.Settlement)) === settlement + 2n * amount
      const spend = await transfer(bank, 'Bob', 'Alice', bob + 1n)
      const cleared = await compliance(bank, 'clearIncoming', one.message.endToEndId, "clear the first payment to Bob's account")
      const returned = await compliance(bank, 'returnIncoming', two.message.endToEndId, 'return the second payment to its sender')
      if (returned.ok) await clearing.debit(amount)
      return [
        check('both payments wait for compliance', screened),
        check('the settlement account rises at once', settlementRose),
        refusedWith('the customer cannot spend the amount until it is cleared', spend, 'ERC20InsufficientUnfrozenBalance'),
        allowed('the cleared payment reaches the customer', cleared),
        allowed('the other is returned to its sender', returned),
        check('the customer has the cleared one only', (await balanceOf(bank, 'Bob')) === bob + amount),
        check('the returned one left the settlement account', (await ledgerBalance(bank, Ledger.Settlement)) === settlement + amount),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Forged paper slip',
    kind: 'adverse',
    group: 'Fraud and attack',
    building: 'branch',
    panel: 'waiting',
    summary: "A teller moves a customer's money on a slip the customer never signed; the customer disputes it and gets it back.",
    control: 'Second-person approval, then freeze and dispute reversal by forced transfer',
    async run(ctx) {
      const { bank } = ctx
      const amount = 8_000n * HKD
      const before = await balanceOf(bank, 'Alice')
      // The teller makes up a slip Alice never signed, paying an accomplice.
      const slip = 'a slip Alice never signed'
      const opened = await transferAtCounter(bank, 'Alice', 'Dave', amount, { slip })
      const ref = refOf(opened, 'OperationOpened')
      const alone = ref ? await decide(bank, 'teller', 'assisted', ref, 'approve') : opened
      const waiting = ref !== undefined && (await operationOf(bank, 'assisted', ref)).status === OperationStatus.Waiting
      const fooled = ref ? await decide(bank, 'supervisor', 'assisted', ref, 'approve') : opened
      const record = ref ? await operationOf(bank, 'assisted', ref) : undefined
      const left = (await balanceOf(bank, 'Alice')) === before - amount
      // Alice is told, and disputes it: Dave's money is frozen, and the reversal waits for compliance.
      const disputed = ref ? await openDispute(bank, 'Alice', 'Dave', amount, ref) : opened
      const dispute = emitted(disputed, 'DisputeOpened') ? eventArg<bigint>(disputed, 'DisputeOpened', 'id') : undefined
      const moveOn = await transfer(bank, 'Dave', 'Bob', (await balanceOf(bank, 'Dave')) - 1n)
      const proposed = dispute !== undefined ? await proposeReversal(bank, dispute) : disputed
      const waitsForCompliance =
        dispute !== undefined && (await bank.read('DisputeReversal', bank.contracts.disputes, 'dispute', [dispute])).status === DisputeStatus.Proposed
      const reversed = dispute !== undefined && proposed.ok ? await approveReversal(bank, dispute) : proposed
      return [
        check('the transfer waits for an approver', waiting),
        refusedWith('the teller alone cannot complete it', alone, 'NotApprover'),
        allowed('it goes through only once a supervisor approves', fooled),
        check(
          'the teller, approver and slip hash are on record',
          record !== undefined &&
            isAddressEqual(record.teller, bank.account('teller')) &&
            isAddressEqual(record.approvers[0], bank.account('supervisor')) &&
            record.slipHash === slipHash(slip),
        ),
        check(
          "the customer is told at once: the operation's event names her",
          emitted(opened, 'OperationOpened') && isAddressEqual(eventArg<Address>(opened, 'OperationOpened', 'customer'), bank.account('Alice')),
        ),
        check('the money left her account', left),
        allowed('her dispute freezes the money where it went', disputed),
        refusedWith('the recipient cannot move it on', moveOn, 'ERC20InsufficientUnfrozenBalance'),
        allowed('back office proposes the reversal', proposed),
        check('the reversal waits for compliance', waitsForCompliance),
        check('compliance approves it, and the money returns', emitted(reversed, 'DisputeReversed')),
        check('the customer is whole again', (await balanceOf(bank, 'Alice')) === before),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Red team',
    kind: 'adverse',
    group: 'Fraud and attack',
    building: 'branch',
    panel: 'story',
    summary: 'An attacker tries one trick after another to exceed their role or steal money, and every attempt should be refused.',
    control: 'Access manager, branch scoping, approval logic, rate limiter, one-use numbers, allow-list, payee register, standing order payees',
    async run(ctx) {
      const { bank } = ctx
      const c = bank.contracts
      // A card authorisation Alice used once, at the ATM, to be replayed.
      const card = await authoriseOnce(ctx)
      const total = (await customerTotal(bank)) + (await supply(bank))
      const stranger = '0x00000000000000000000000000000000000bad00' as const
      // Its own teller role is at branch 2: it opens a paper operation there and tries to approve it itself.
      const own = await transferAtCounter(bank, 'Bob', 'Carol', 100n * HKD, { slip: 'red team slip' }, 'red team', 2n)
      const ownRef = refOf(own, 'OperationOpened')
      const approveOwn = ownRef ? await decide(bank, 'red team', 'assisted', ownRef, 'approve') : own
      // Its own operation is cancelled again, so the money it moved goes back.
      if (ownRef) await bank.act('red team', 'branch', 'cancel it again', [bank.call('AssistedOperations', c.assisted, 'cancel', [ownRef])])
      const forced = await bank.act(
        'red team',
        'branch',
        'call the forced transfer directly',
        [bank.call('DepositToken', c.token, 'forcedTransfer', [bank.account('Alice'), bank.account('red team'), 100n * HKD])],
        { attempt: { from: bank.account('Alice'), to: bank.account('red team'), amount: 100n * HKD } },
      )
      const atOtherBranch = await bank.act(
        'red team',
        'branch',
        'take cash in at branch 1 with a teller role for branch 2',
        [bank.call('CashOperations', c.cash, 'deposit', [1n, bank.account('Alice'), 100n * HKD])],
        { attempt: { from: zeroAddress, to: bank.account('Alice'), amount: 100n * HKD } },
      )
      const replay = await submitAtmWithdrawal(bank, 'Alice', card)
      const notOnboarded = await bank.act(
        'Alice',
        'app',
        'send money to an account that is not onboarded',
        [bank.call('DepositToken', c.token, 'transfer', [stranger, 100n * HKD])],
        { attempt: { from: bank.account('Alice'), to: stranger, amount: 100n * HKD } },
      )
      // With Alice's phone in hand: more than the app limit, then a stranger above the small limit.
      const overAppLimit = await transfer(bank, 'Alice', 'Bob', bank.settings.appLimit + HKD)
      const strangerPaid = await payOut(bank, 'Alice', "the red team's account at another bank", bank.settings.unregisteredPayeeLimit + HKD)
      // A standing order would pay the stranger month after month past both limits, so it needs a registered payee.
      const strangerOrder = await setUpStandingOrder(bank, 'Alice', { elsewhere: "the red team's account at another bank" }, bank.settings.appLimit, 12n)
      return [
        // It holds no approving role, so the ladder refuses it before it could approve its own.
        refusedWith('approving its own operation is refused', approveOwn, 'NotApprover'),
        refusedWith('calling the forced transfer directly is refused', forced, 'AccessManagedUnauthorized'),
        refusedWith('acting at this branch with a teller role for another is refused', atOtherBranch, 'NotTeller'),
        refusedWith('replaying a used authorisation is refused, naming the one-use number', replay, 'InvalidAccountNonce'),
        refusedWith('sending to an account that is not onboarded is refused, naming the allow-list', notOnboarded, 'ERC20UserRestricted'),
        refusedWith('more than the app limit is refused', overAppLimit, 'DailyLimitExceeded'),
        refusedWith('a payee never registered is paid no more than the small limit', strangerPaid, 'DailyLimitExceeded'),
        refusedWith('a standing order to a payee never registered is refused', strangerOrder, 'PayeeNotInEffect'),
        check('no balance changes', (await customerTotal(bank)) + (await supply(bank)) === total),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Ledger mismatch',
    kind: 'adverse',
    group: 'Operational incident',
    building: 'water-tower',
    panel: 'balance sheet',
    summary: "An outside statement or a cash count disagrees with the bank's books, and the bank must notice and report it.",
    control: "The attested figures contract's comparison with the ledger; reconciliation by finance",
    async run(ctx) {
      const { bank, clearing } = ctx
      // The clearing system charges a fee the bank never booked.
      await clearing.debit(25n * HKD)
      const statement = await closeDay(ctx)
      // Counted after the close, which may post scheduled work such as an instalment collected.
      const entries = await bank.read('GeneralLedger', bank.contracts.ledger, 'entryCount', [])
      const current = await bank.read('Attestations', bank.contracts.attestations, 'isCurrent', [Ledger.Settlement])
      // A cash count that differs is marked the same way.
      const vaultCash = await cashAt(bank, vault())
      const count = await countCash(bank, vault(), vaultCash - 100n * HKD, 'the vault')
      // Finance reports both to the regulator, each against what it concerns.
      const incidents = () => bank.read('IncidentLog', bank.contracts.incidents, 'incidentCount', [])
      const before = await incidents()
      const statementId = eventArg<Hex>(statement, 'StatementAccepted', 'statementId')
      const countId = numberToHex(eventArg<bigint>(count, 'CashCounted', 'id'), { size: 32 })
      const reported = await reportIncident(bank, 'statement mismatch', statementId, report('the clearing statement'))
      const countReported = await reportIncident(bank, 'cash count mismatch', countId, report('the vault count'))
      const entriesReported = await bank.read('GeneralLedger', bank.contracts.ledger, 'entryCount', [])
      // Settled: the clearing system refunds the fee it charged in error, and the vault is counted again.
      await clearing.refund(25n * HKD)
      const recount = await countCash(bank, vault(), vaultCash, 'the vault again')
      const next = await closeDay(ctx)
      return [
        check('the reconciliation line fails', matched(statement, 'StatementAccepted') === false),
        check('the figure is marked, not current', !current),
        check('the cash count that differs is marked too', matched(count, 'CashCounted') === false),
        check('nothing is posted to make them agree', entriesReported === entries),
        check(
          'the incident is recorded and reported',
          emitted(reported, 'IncidentReported') &&
            eventArg<Hex>(reported, 'IncidentReported', 'subject') === statementId &&
            emitted(countReported, 'IncidentReported') &&
            (await incidents()) === before + 2n,
        ),
        check('once the fee is refunded, the next statement matches', matched(next, 'StatementAccepted') === true),
        check('the vault counted again matches', matched(recount, 'CashCounted') === true),
        ...(await invariants(bank)),
      ]
    },
  },
  {
    name: 'Pause and resume',
    kind: 'adverse',
    group: 'Operational incident',
    building: 'town-hall',
    panel: 'story',
    summary: 'Risk stops the bank in an incident, then tries to start it again itself; only governance can, and only after its time lock.',
    control: 'Pause by risk on the deposit token, where every movement ends; resume only by governance multi-signature and time lock',
    async run(ctx) {
      const { bank } = ctx
      const { token } = bank.contracts
      const total = (await customerTotal(bank)) + (await supply(bank))
      const paused = await bank.act('risk', 'head office', 'pause the bank in an incident', [bank.call('DepositToken', token, 'pause', [])])
      // Customers, the branch and the savings vault are all stopped where every movement ends.
      const transferred = await transfer(bank, 'Alice', 'Bob', 100n * HKD)
      const cashIn = await cashDeposit(bank, 'Bob', 100n * HKD)
      const saved = await payIntoSavings(bank, 'Carol', 100n * HKD)
      // The scheduler's trigger is refused while paused, whether or not anything is due, so nothing is missed.
      // Where the clock can be moved, a day passes paused, so its interest is held up and paid after the resume.
      if (bank.chain.local) await advance(bank.chain, DAY)
      const interestPaused = await triggerInterest(bank)
      const unchanged = (await customerTotal(bank)) + (await supply(bank)) === total
      const riskResumes = await bank.act('risk', 'head office', 'resume the bank itself', [bank.call('DepositToken', token, 'unpause', [])])
      const decision = await scheduleDecision(bank, 'governance officers', 'resume the bank', [bank.call('DepositToken', token, 'unpause', [])])
      const early = await carryOut(bank, decision)
      await advance(bank.chain, bank.settings.governanceDelay)
      const resumed = await carryOut(bank, decision)
      // Later presets run on the same bank, so it is never left paused, whatever the checks find.
      if (await bank.read('DepositToken', token, 'paused', [])) await govern(bank, 'governance officers', 'resume the bank', [bank.call('DepositToken', token, 'unpause', [])])
      const after = await transfer(bank, 'Alice', 'Bob', 100n * HKD)
      const caughtUp = await triggerInterest(bank)
      return [
        allowed('risk pauses the bank', paused),
        refusedWith('a transfer is refused as paused', transferred, 'EnforcedPause'),
        refusedWith('a cash deposit at the counter is refused as paused', cashIn, 'EnforcedPause'),
        refusedWith('paying into savings is refused as paused', saved, 'EnforcedPause'),
        refusedWith('the scheduler is refused while paused, so nothing is missed', interestPaused, 'EnforcedPause'),
        check('nothing moves while paused', unchanged),
        refusedWith('risk cannot resume', riskResumes, 'AccessManagedUnauthorized'),
        refusedWith("governance's resume waits for its time lock", early, 'TimelockUnexpectedOperationState'),
        allowed('governance resumes after the time lock', resumed),
        allowed('money moves again', after),
        bank.chain.local
          ? check('the interest held up is paid once the bank resumes', emitted(caughtUp, 'InterestPaid'))
          : allowed('the scheduler runs again once the bank resumes', caughtUp),
        ...(await invariants(bank)),
      ]
    },
  },

  // Financial stress

  // Before lending stopped by the capital ratio, which leaves no room for its loan when the presets run in
  // order on one bank.
  {
    name: 'Loan in arrears',
    kind: 'adverse',
    group: 'Financial stress',
    building: 'lending-office',
    panel: 'balance sheet',
    summary: "A borrower cancels their loan's mandate, so its instalments cannot be collected: it goes into arrears, then default, and is written off.",
    control: "Scheduled collection under the borrower's mandate, the loan's stage and its loss allowance",
    async run(ctx) {
      const { bank } = ctx
      const { loans } = bank.contracts
      await closeDay(ctx)
      const { name } = await mostRoom(bank)
      const loan = await lend(bank, name, ARREARS_LOAN)
      if (!loan.ref || !loan.outcome.ok) return [allowed('the loan is drawn', loan.outcome), ...(await invariants(bank))]
      const ref = loan.ref
      const read = () => bank.read('Loans', loans, 'loan', [ref])
      const drawn = await read()
      const cancelled = await cancelMandate(bank, name, ref)
      // Each month the day's close finds another instalment it cannot take.
      const months: { stage: number; allowance: bigint }[] = []
      for (let i = 0; i < 3; i++) {
        await nextInstalment(ctx)
        const l = await read()
        months.push({ stage: l.stage, allowance: l.allowance })
      }
      const defaulted = await read()
      if (defaulted.stage === LoanStage.Default) {
        await govern(bank, 'governance officers', `write off loan ${ref.slice(0, 10)}`, [bank.call('Loans', loans, 'writeOff', [ref])])
      }
      const written = await read()
      const shortfall = defaulted.outstanding - defaulted.allowance
      const { performingBps, arrearsBps, defaultBps } = bank.settings.allowanceRates
      const at = (bps: bigint) => (ARREARS_LOAN * bps + BPS - 1n) / BPS
      const stages = [LoanStage.Arrears, LoanStage.Arrears, LoanStage.Default]
      const allowances = [at(arrearsBps), at(arrearsBps), at(defaultBps)]
      return [
        check('the loan is drawn with its performing allowance', drawn.allowance === at(performingBps)),
        allowed('the borrower cancels its mandate', cancelled),
        check(
          'the missed collections put it into arrears, then default at the third',
          months.every((m, i) => m.stage === stages[i]),
          `${months.map((m) => Object.keys(LoanStage)[m.stage]).join(', ')}; paid ${defaulted.paid}`,
        ),
        check('the allowance rises at the set rates', months.every((m, i) => m.allowance === allowances[i]), months.map((m) => hkd(m.allowance)).join(', ')),
        check(
          'governance writes it off against the allowance, the shortfall on equity',
          written.status === LoanStatus.WrittenOff && written.outstanding === 0n && shortfall === ARREARS_LOAN - at(defaultBps),
        ),
        ...(await invariants(bank)),
      ]
    },
  },

  {
    name: 'Run on deposits',
    kind: 'adverse',
    group: 'Financial stress',
    building: 'post-office',
    panel: 'balance sheet',
    summary: 'Customers pay out more at once than the settlement account holds; the payments queue until treasury sells securities, and then drain.',
    control: 'Payments queue when the settlement account is short; liquidity ratio; a sale of securities booked on the custodian’s settlement confirmation',
    async run(ctx) {
      const { bank, clearing, custodian } = ctx
      const { payments } = bank.contracts
      const queued = async () => {
        const [tail, head] = await Promise.all([bank.read('Payments', payments, 'queueTail', []), bank.read('Payments', payments, 'queueHead', [])])
        return tail - head
      }
      const settlement = () => ledgerBalance(bank, Ledger.Settlement)
      const ratioBefore = await liquidityRatio(bank)
      // The other customers, together, pay out more than the settlement account holds, each payment below
      // the screening threshold so that compliance does not hold it.
      const [queuedBefore, settlementBefore] = await Promise.all([queued(), settlement()])
      const payment = bank.settings.screeningThreshold - 1_000n * HKD
      const count = (settlementBefore + RUN_MARGIN + payment - 1n) / payment
      const paidOut = count * payment
      const hash = payeeHash('their accounts at other banks')
      const paid = await bank.act(
        'other customers',
        'app',
        `pay out ${count} payments of ${hkd(payment)} to accounts at other banks`,
        [bank.call('DepositToken', bank.contracts.token, 'approve', [payments, paidOut]), ...Array.from({ length: Number(count) }, () => bank.call('Payments', payments, 'pay', [payment, hash]))],
        { attempt: { from: bank.account('other customers'), to: payments, amount: paidOut } },
      )
      if (!paid.ok) throw new Error(`The run could not pay out: ${paid.error}`)
      const queueGrew = await queued()
      await releasePayments(bank, 200n)
      const stuck = await queued()
      const leftInSettlement = await settlement()
      const ratioFell = await liquidityRatio(bank)
      const needed = stuck * payment - leftInSettlement
      const sale = ((needed + SALE_ROUND - 1n) / SALE_ROUND) * SALE_ROUND
      const sold = await sellSecurities(bank, custodian, sale)
      await releasePayments(bank, 200n)
      const drained = await queued()
      const closed = await closeDay(ctx)
      const holdings = await bank.read('Attestations', bank.contracts.attestations, 'figure', [Ledger.Securities])
      const ratioAfter = await liquidityRatio(bank)
      const minimum = bank.settings.liquidityMinimum
      // Capital is checked first, so on a bank whose capital is already used up, as tour beat 5 leaves it,
      // the refusal names capital.
      const capitalRoom = (await largestLoanWithinCapital(bank)) >= ROUTINE_LOAN
      const attempt = ratioAfter < minimum ? await lend(bank, (await mostRoom(bank)).name, ROUTINE_LOAN) : undefined
      if (attempt?.ref && !attempt.outcome.ok) await cancelLoan(bank, attempt.ref)
      const loan = attempt?.outcome
      // The run subsides: the money comes back from the other banks, and compliance clears it in, so the
      // liquidity ratio is back above its minimum for the next scenario.
      const back = await clearing.creditAdvice(bank.account('other customers'), paidOut)
      const returned = await clearing.relayCredit(back, `relay a payment of ${hkd(paidOut)} back to the other customers`)
      const cleared = returned.ok ? await compliance(bank, 'clearIncoming', back.message.endToEndId, 'clear the money coming back in') : returned
      return [
        check('the payments out join the queue', queueGrew - queuedBefore === count, `${queueGrew - queuedBefore} of ${count} queued`),
        check('the queue stops where the settlement account runs short', stuck > 0n && leftInSettlement < payment, `${stuck} left, ${hkd(leftInSettlement)} in settlement`),
        check('no payment is released beyond the settlement balance', (queueGrew - stuck) * payment <= settlementBefore, `${hkd((queueGrew - stuck) * payment)} released of ${hkd(settlementBefore)}`),
        check('the liquidity ratio falls as the payments leave', ratioFell < ratioBefore, `${ratioBefore} to ${ratioFell} bps`),
        allowed('treasury sells securities, booked on the custodian’s confirmation', sold),
        check('every queued payment goes through once funded', drained === 0n),
        check('the next statements of the clearing system and the custodian match', matched(closed, 'StatementAccepted') === true && holdings.matched),
        loan === undefined
          ? check('lending is refused while the liquidity ratio is below its minimum', false, `the ratio is ${ratioAfter} bps, above ${minimum}`)
          : refusedWith('lending is refused while the liquidity ratio is below its minimum', loan, capitalRoom ? 'LiquidityRatioBelowMinimum' : 'CapitalRatioBelowMinimum'),
        check('the bank stays solvent throughout', (await capitalRatio(bank)) >= bank.settings.capitalMinimum),
        allowed('the money comes back once the run subsides', cleared),
        check('the liquidity ratio recovers above its minimum', (await liquidityRatio(bank)) >= minimum),
        ...(await invariants(bank)),
      ]
    },
  },
  {
    name: 'Lending stopped by the capital ratio',
    kind: 'adverse',
    group: 'Financial stress',
    building: 'lending-office',
    panel: 'balance sheet',
    summary: 'The bank lends until the next loan would take its capital below the minimum, and that loan is refused while a smaller one still goes through.',
    control: 'Lending guard: the capital and liquidity ratios after every drawdown',
    async run(ctx) {
      const { bank } = ctx
      // Lending rests on figures reconciled within the statement maximum age.
      await closeDay(ctx)
      // Loans of 500,000, each to the customer with the most room under their cap, until one is refused.
      // Capital stops it within a few loans, long before every holder has had one.
      const drawn: bigint[] = []
      let refused: { ref?: Hex; outcome: Outcome } | undefined
      let supplyUnchanged = false
      for (let i = 0; i < Holders.length && !refused; i++) {
        const { name, room } = await mostRoom(bank)
        const amount = room < LOAN ? room : LOAN
        if (amount === 0n) break
        const before = await supply(bank)
        const loan = await lend(bank, name, amount)
        if (loan.outcome.ok) drawn.push(await capitalRatio(bank))
        else {
          refused = loan
          supplyUnchanged = (await supply(bank)) === before
        }
      }
      // The credit officer cancels the loan the guard refused, and a smaller one within the ratio is drawn.
      if (refused?.ref) await cancelLoan(bank, refused.ref)
      const { name, room } = await mostRoom(bank)
      const within = await largestLoanWithinCapital(bank)
      const small = [SMALL_LOAN, within, room].reduce((a, b) => (a < b ? a : b))
      const smaller = small >= LOAN_STEP ? (await lend(bank, name, small)).outcome : undefined
      const minimum = bank.settings.capitalMinimum
      return [
        check('the capital ratio falls towards its minimum, never below it', drawn.every((r) => r >= minimum), drawn.map((r) => `${r} bps`).join(', ')),
        refused ? refusedWith('a drawdown is refused naming the capital ratio', refused.outcome, 'CapitalRatioBelowMinimum') : check('a drawdown is refused naming the capital ratio', false, 'none was refused'),
        check('the refused drawdown creates no tokens', supplyUnchanged),
        smaller ? allowed('a smaller loan within the ratio still goes through', smaller) : check('a smaller loan within the ratio still goes through', false, 'no room left under the capital ratio'),
        check('the capital ratio holds after it', (await capitalRatio(bank)) >= minimum),
        ...(await invariants(bank)),
      ]
    },
  },
  {
    name: 'Buffer exhausted, then custodian silent',
    kind: 'adverse',
    group: 'Financial stress',
    building: 'reserve-vault',
    panel: 'reserve',
    summary: 'Conversions outpace the custodian’s confirmations until the buffer is used up; later the custodian stops confirming the reserve at all.',
    control: 'Mint guard on the stablecoin: funds in transit capped by the buffer, and no issuance on a stale confirmation',
    async run(ctx) {
      const { bank, custodian } = ctx
      await readyReserve(ctx)
      const start = await stablecoinSupply(bank)
      // The other customers, together, convert the whole buffer before the custodian confirms any of it.
      const room = await headroom(bank)
      const filled = await convertToStablecoin(bank, 'other customers', room)
      const over = await convertToStablecoin(bank, 'Alice', SMALL_CONVERSION)
      const confirmed = await confirmReserve(ctx)
      const again = await convertToStablecoin(bank, 'Alice', SMALL_CONVERSION)
      // The custodian goes silent, and its last confirmation ages past the reserve statement maximum age.
      custodian.silent = true
      let stale: Outcome
      let redeemedAlice: Outcome
      let redeemedOthers: Outcome
      try {
        await operator(bank, 'the custodian stops confirming the reserve')
        await advance(bank.chain, bank.settings.reserveMaxAge + 60n)
        stale = await convertToStablecoin(bank, 'Alice', SMALL_CONVERSION)
        // Redemption at par works throughout.
        redeemedAlice = await redeemStablecoin(bank, 'Alice', SMALL_CONVERSION)
        redeemedOthers = await redeemStablecoin(bank, 'other customers', room)
      } finally {
        custodian.silent = false
      }
      // The custodian is heard from again as the day closes: it returns what was redeemed and confirms the reserve.
      await operator(bank, 'the custodian confirms the reserve again')
      await closeDay(ctx)
      const [restored, supply] = await Promise.all([headroom(bank), stablecoinSupply(bank)])
      return [
        allowed('the other customers convert the whole buffer', filled),
        refusedWith('a conversion beyond the buffer is refused while the funds are in transit', over, 'ERC20ExceededSupply'),
        allowed("the custodian's confirmation is accepted", confirmed!),
        allowed('and the conversion goes through once the buffer is restored', again),
        refusedWith('once the confirmation is stale, all issuance stops', stale, 'ERC20ExpiredCollateral'),
        allowed('a holder still redeems at par', redeemedAlice),
        allowed('and so do the other customers', redeemedOthers),
        check('a fresh confirmation restores issuance', restored > 0n, hkd(restored)),
        check('the stablecoin outstanding is back where it started', supply === start, `${hkd(supply)}, from ${hkd(start)}`),
        ...(await invariants(bank)),
      ]
    },
  },
  {
    name: 'Redemption surge',
    kind: 'adverse',
    group: 'Financial stress',
    building: 'reserve-vault',
    panel: 'reserve',
    summary: 'Many holders redeem at once, one of them frozen; their deposits are credited at par at once and the custodian returns the reserve as the day closes.',
    control: 'Redemption at par, at once; funds due from the reserve not counted as liquid; the custodian returns no more than was burned',
    async run(ctx) {
      const { bank, custodian } = ctx
      await readyReserve(ctx)
      // Carol always converts, as the hold reaches her stablecoin; the others as their balances allow.
      const surge = [SURGE[0]!, ...(await affordable(bank, SURGE.slice(1)))]
      for (const [name, amount] of surge) await convertToStablecoin(bank, name, amount)
      await confirmReserve(ctx)
      // Support freezes Carol's money while a stolen phone is looked into, reaching past her deposits to her stablecoin.
      const carol = await stablecoinOf(bank, 'Carol')
      const held = await placeHold(bank, 'Carol', (await balanceOf(bank, 'Carol')) + carol, 'a report of a stolen phone')
      const holdId = eventArg<bigint>(held, 'Placed', 'id')
      const [supplyBefore, dueBefore, liquidBefore, depositsBefore] = await Promise.all([
        stablecoinSupply(bank),
        ledgerBalance(bank, Ledger.DueFromReserve),
        liquid(bank),
        supply(bank),
      ])
      // Every holder redeems all they hold at once.
      const redemptions: { name: string; amount: bigint; outcome: Outcome }[] = []
      for (const [name] of surge) {
        const amount = await stablecoinOf(bank, name)
        redemptions.push({ name, amount, outcome: await redeemStablecoin(bank, name, amount) })
      }
      const paid = redemptions.filter((r) => r.outcome.ok)
      const total = paid.reduce((a, r) => a + r.amount, 0n)
      const [supplyAfter, dueAfter, liquidAfter, depositsAfter] = await Promise.all([
        stablecoinSupply(bank),
        ledgerBalance(bank, Ledger.DueFromReserve),
        liquid(bank),
        supply(bank),
      ])
      const atPar = paid.every((r) => emitted(r.outcome, 'Redeemed') && emitted(r.outcome, 'EntryPosted'))
      // A return of more than was burned is refused.
      if (!paid.length) throw new Error('No holder could redeem, so the surge has nothing to test')
      const first = paid[0]!.outcome
      const over = await custodian.returnReleased(eventArg<Hex>(first, 'Redeemed', 'ref'), paid[0]!.amount + 1n)
      const mark = lastSeq(bank)
      await closeDay(ctx)
      const returned = amountSince(bank, mark, 'StablecoinReserve', 'ReserveReturned')
      const [dueClosed, matchedClosed] = await Promise.all([ledgerBalance(bank, Ledger.DueFromReserve), reserveMatched(bank)])
      // Support's inquiry clears; the supervisor lifts the hold and Carol redeems.
      const lifted = await liftHold(bank, holdId)
      const carolLater = await redeemStablecoin(bank, 'Carol', carol)
      const frozen = redemptions.find((r) => r.name === 'Carol')!.outcome
      return [
        allowed('support places a hold on Carol, reaching her stablecoin', held),
        check('every other holder redeems at par, in one transaction each', paid.length === surge.length - 1 && atPar),
        refusedWith("the frozen holder's redemption is held, naming the freeze", frozen, 'ERC20InsufficientUnfrozenBalance'),
        check('stablecoin outstanding falls by what was redeemed', supplyBefore - supplyAfter === total, hkd(supplyBefore - supplyAfter)),
        check('deposits rise at once by the same', depositsAfter - depositsBefore === total),
        check('funds due back from the reserve rise by the same, and are not counted as liquid', dueAfter - dueBefore === total && liquidAfter === liquidBefore),
        refusedWith('the custodian cannot return more than was burned', over, 'UnknownRelease'),
        check('the custodian returns what was burned as the day closes', returned === dueAfter && dueClosed === 0n, `${hkd(returned)} of ${hkd(dueAfter)}`),
        check("the custodian's reserve statement matches the reserve recorded", matchedClosed),
        allowed('the hold is lifted', lifted),
        allowed('and Carol redeems', carolLater),
        ...(await invariants(bank)),
      ]
    },
  },
]

// The stablecoin day's conversions, each redeemed later the same day.
// The first two whose unfrozen balance covers it convert, as earlier presets may have spent or held some.
const STABLECOIN_DAY: [string, bigint][] = [
  ['Dave', 20_000n * HKD],
  ['Bob', 5_000n * HKD],
  ['Alice', 5_000n * HKD],
  ['Carol', 5_000n * HKD],
]
// Alice's conversion that meets the full buffer, and the holders who redeem at once in the surge.
const SMALL_CONVERSION = 1_000n * HKD
const SURGE: [string, bigint][] = [
  ['Carol', 5_000n * HKD],
  ['Alice', 10_000n * HKD],
  ['Bob', 10_000n * HKD],
  ['other customers', 150_000n * HKD],
]

// Those of `list` whose unfrozen balance covers their amount, at most `count` of them.
async function affordable(bank: Bank, list: [string, bigint][], count = list.length): Promise<[string, bigint][]> {
  const available = await Promise.all(list.map(([name]) => availableOf(bank, name)))
  return list.filter(([, amount], i) => available[i]! >= amount).slice(0, count)
}

// Settlement, cash and securities: what the liquidity ratio counts.
async function liquid(bank: Bank): Promise<bigint> {
  const all = await Promise.all([Ledger.Settlement, Ledger.Cash, Ledger.Securities].map((a) => ledgerBalance(bank, a)))
  return all.reduce((a, b) => a + b, 0n)
}

// The loans the tour beat 5 table in docs/scenarios.md draws, one by one, and the smaller one that fits after
// the refusal; and the whole dollars a smaller loan is rounded down to.
const LOAN = 500_000n * HKD
const SMALL_LOAN = 300_000n * HKD
const LOAN_STEP = 1_000n * HKD
// How far the run on deposits goes past the settlement balance, and the round amounts treasury sells in.
const RUN_MARGIN = 300_000n * HKD
const SALE_ROUND = 100_000n * HKD
const BPS = 10_000n
// The loan lending and savings draws each day, and the loan in arrears in docs/scenarios.md.
const ROUTINE_LOAN = 10_000n * HKD
// What the saver in lending and savings pays in for the month.
const ROUTINE_SAVING = 20_000n * HKD
// Carol's monthly standing order to Dave, and its number of payments.
const ROUTINE_ORDER = 500n * HKD
const ROUTINE_ORDER_PAYMENTS = 12n

// The events of one kind the timeline recorded after line `seq`.
// The total amount of one event since a story line.
function amountSince(bank: Bank, seq: number, contract: string, name: string): bigint {
  return eventsSince(bank, seq, contract, name).reduce((sum, e) => sum + BigInt(e.args.amount as bigint), 0n)
}

// The latest story line, to look at what comes after it.
function lastSeq(bank: Bank): number {
  return bank.timeline.lines.at(-1)?.seq ?? 0
}

function eventsSince(bank: Bank, seq: number, contract: string, name: string) {
  return bank.timeline.lines
    .filter((l) => l.seq > seq)
    .flatMap((l) => l.events)
    .filter((e) => e.contract === contract && e.name === name)
}

// Carol's active standing order to Dave, if a run before set one up.
async function carolsOrderToDave(bank: Bank): Promise<Hex | undefined> {
  const { orders } = bank.contracts
  for (const ref of (await orderRefs(bank)).reverse()) {
    const o = await bank.read('StandingOrders', orders, 'order', [ref])
    if (o.status === OrderStatus.Active && isAddressEqual(o.payer, bank.account('Carol')) && isAddressEqual(o.to, bank.account('Dave'))) return ref
  }
  return undefined
}

// Carol's standing order to Dave, set up afresh, with its reference if it was allowed.
async function setUpRoutineOrder(bank: Bank): Promise<{ ref?: Hex; outcome: Outcome }> {
  const outcome = await setUpStandingOrder(bank, 'Carol', { customer: 'Dave' }, ROUTINE_ORDER, ROUTINE_ORDER_PAYMENTS)
  return { ref: refOf(outcome, 'OrderSetUp'), outcome }
}
const ARREARS_LOAN = 20_000n * HKD

// The customer with the most room left under the per-customer lending cap, and how much, the first in
// the opening balance sheet's order on a tie. Once all devices lost has run, the supervisor has recovered
// Dave's account and may not approve his loans, so a customer the credit officer or the supervisor
// recovered is passed over; the other customers, held together, stand in once the rest have no room.
async function mostRoom(bank: Bank): Promise<{ name: string; room: bigint }> {
  const { loans, recovery } = bank.contracts
  const cap = bank.settings.lendingCaps.perCustomer
  const staff = ['credit officer', 'supervisor'].map((n) => bank.account(n))
  const rooms = await Promise.all(
    Holders.map(async (name) => {
      const account = bank.account(name)
      const [exposure, ...recovered] = await Promise.all([
        bank.read('Loans', loans, 'exposure', [account]),
        ...staff.map((s) => bank.read('AccountRecovery', recovery, 'involved', [account, s])),
      ])
      return { name: name as string, room: recovered.some(Boolean) || exposure >= cap ? 0n : cap - (exposure as bigint) }
    }),
  )
  return rooms.reduce((best, r) => (r.room > best.room ? r : best))
}

function capitalRatio(bank: Bank): Promise<bigint> {
  return bank.read('LendingGuard', bank.contracts.guard, 'capitalRatioBps', [])
}

function liquidityRatio(bank: Bank): Promise<bigint> {
  return bank.read('LendingGuard', bank.contracts.guard, 'liquidityRatioBps', [])
}

// The largest loan, in whole thousands of dollars, the capital ratio would still hold after: equity less
// the loan's allowance, over loans net of the allowance plus what the loan adds, at the minimum.
async function largestLoanWithinCapital(bank: Bank): Promise<bigint> {
  const [equityBalance, loans, allowance] = await Promise.all([Ledger.Equity, Ledger.Loans, Ledger.Allowance].map((a) => ledgerBalance(bank, a)))
  const equity = -equityBalance!
  const netLoans = loans! + allowance!
  const m = bank.settings.capitalMinimum
  const a = bank.settings.allowanceRates.performingBps
  const headroom = equity * BPS - m * netLoans
  if (headroom <= 0n) return 0n
  const loan = (headroom * BPS) / (m * (BPS - a) + a * BPS)
  return (loan / LOAN_STEP) * LOAN_STEP
}

// Alice withdraws once at the ATM, which uses her card's authorisation, and the authorisation is kept to
// be replayed.
async function authoriseOnce(ctx: Context) {
  const { bank } = ctx
  const card = await authorise(bank, 'Alice', { module: 'cash', purpose: 'ATM_WITHDRAWAL', branch: 1n, recipient: bank.account('ATM') }, 100n * HKD)
  const used = await submitAtmWithdrawal(bank, 'Alice', card)
  const ref = refOf(used, 'WithdrawalHeld')
  if (ref) await reportDispense(bank, ref, true)
  return card
}

// The report finance sends the regulator about `what`; only its hash goes on chain.
function report(what: string): string {
  return `finance's report to the regulator of ${what}, which did not match the ledger`
}

function moduleHolds(bank: Bank): Promise<bigint> {
  return bank.read('DepositToken', bank.contracts.token, 'balanceOf', [bank.contracts.payments])
}
