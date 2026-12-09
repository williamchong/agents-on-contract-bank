// The custodian, simulated only as far as milestone 3 needs it: an outside party holding the bank's liquid
// securities, which issues a holdings statement (semt.002) each day and settles the bank's sales, each signed
// with its own key, which the bank's partner key register holds. A sale settles delivery against payment:
// the bills leave its books and the clearing system credits the bank's settlement account together, and the
// custodian confirms the settlement (sese.025), which the partner adapter relays. Its books follow what it
// settled, as the clearing system's do. Its statements follow on from the last one the bank accepted. The
// lending guard needs the figure current to lend. Apart from the securities it holds the stablecoin reserve,
// which the clearing system pays into for each conversion and top-up: it signs a reserve statement of it as
// each day closes, unless it has gone silent, and under its standing instruction returns to the settlement
// account what each redemption or withdrawal of excess released, with a signed return confirmation. See
// docs/architecture.md#services and open questions 27, 32 and 33 in docs/plan.md.

import { keccak256, toBytes, type Hex } from 'viem'
import { partnerKey, type Bank } from './bank.ts'
import { Ledger, Opening } from './books.ts'
import { relayStatement, statementFields, type Clearing } from './clearing.ts'
import type { Outcome } from './submission.ts'

export interface SettlementConfirmation {
  message: {
    tradeRef: Hex
    amount: bigint
    settledAt: bigint
    documentHash: Hex
  }
  signature: Hex
}

const returnFields = [
  { name: 'ref', type: 'bytes32' },
  { name: 'amount', type: 'uint256' },
  { name: 'settledAt', type: 'uint256' },
  { name: 'documentHash', type: 'bytes32' },
] as const

const confirmationFields = [
  { name: 'tradeRef', type: 'bytes32' },
  { name: 'amount', type: 'uint256' },
  { name: 'settledAt', type: 'uint256' },
  { name: 'documentHash', type: 'bytes32' },
] as const

export class Custodian {
  private readonly bank: Bank
  private readonly clearing: Clearing
  private readonly book: { time: bigint; holding: bigint }[]
  private confirmations = 0n
  // What the custodian has returned from the reserve to the bank, in time order.
  private readonly returned: { time: bigint; amount: bigint }[] = []
  private reserveSequence = 0n
  // A custodian gone silent signs no reserve statement, as the custodian silent scenario injects.
  silent = false

  private constructor(bank: Bank, clearing: Clearing, openedAt: bigint) {
    this.bank = bank
    this.clearing = clearing
    this.book = [{ time: openedAt, holding: Opening.securities }]
  }

  static async open(bank: Bank, clearing: Clearing): Promise<Custodian> {
    return new Custodian(bank, clearing, await bank.now())
  }

  holding(at?: bigint): bigint {
    let holding = this.book[0]!.holding
    for (const e of this.book) if (at === undefined || e.time <= at) holding = e.holding
    return holding
  }

  // Settles a sale the bank instructed and approved, delivery against payment, and confirms it.
  async settle(tradeRef: Hex, amount: bigint): Promise<SettlementConfirmation> {
    if (amount > this.holding()) throw new Error(`The custodian holds ${this.holding()}, less than the ${amount} sold`)
    const settledAt = await this.clearing.settleDelivery(amount)
    this.book.push({ time: settledAt, holding: this.holding() - amount })
    const message = { tradeRef, amount, settledAt, documentHash: keccak256(toBytes(`sese.025 ${++this.confirmations}`)) }
    const signature = this.bank.signer.signAsPartner(partnerKey.custodian, {
      domain: { name: 'SecuritiesSales', version: '1', chainId: this.bank.chain.chainId, verifyingContract: this.bank.contracts.sales },
      types: { SettlementConfirmation: confirmationFields },
      primaryType: 'SettlementConfirmation',
      message,
    } as never)
    return { message, signature }
  }

  // The partner adapter relays a settlement confirmation, which books the sale.
  relay(confirmation: SettlementConfirmation): Promise<Outcome> {
    return this.bank.relay(
      'partner adapter',
      'partner',
      'relay the custodian’s settlement confirmation',
      this.bank.call('SecuritiesSales', this.bank.contracts.sales, 'settle', [confirmation.message, confirmation.signature]),
    )
  }

  // The stablecoin reserve it holds at `at`: what the clearing system paid in, less what it returned.
  async reserve(at?: bigint): Promise<bigint> {
    await this.clearing.sync()
    const upTo = <T extends { time: bigint }>(list: T[]) => list.filter((e) => at === undefined || e.time <= at)
    const paidIn = upTo(this.clearing.toReserve).reduce((a, e) => a + e.balance, 0n)
    return paidIn - upTo(this.returned).reduce((a, e) => a + e.amount, 0n)
  }

  // Its reserve statement as of `asOf`, which anyone relays to the reserve module to be compared with the
  // reserve the bank recorded and reported to the mint guard; none while it is silent, or before it holds any.
  async reserveStatement(asOf: bigint): Promise<Outcome | undefined> {
    if (this.silent) return undefined
    const closingBalance = await this.reserve(asOf)
    if (closingBalance === 0n && this.reserveSequence === 0n) return undefined
    const sequence = ++this.reserveSequence
    const message = {
      statementId: keccak256(toBytes(`reserve statement ${sequence}`)),
      sequence,
      closingBalance,
      asOf,
      documentHash: keccak256(toBytes(`reserve statement document ${sequence}`)),
    }
    const signature = this.bank.signer.signAsPartner(partnerKey.custodian, {
      domain: this.reserveDomain(),
      types: { ReserveStatement: statementFields },
      primaryType: 'ReserveStatement',
      message,
    } as never)
    const { reserve } = this.bank.contracts
    return this.bank.relay('finance', 'head office', `reconcile the custodian's reserve statement ${sequence}`, this.bank.call('StablecoinReserve', reserve, 'acceptStatement', [message, signature]))
  }

  // Under its standing instruction, returns what a redemption or a withdrawal of excess released, `amount`
  // under `ref`, to the bank's settlement account through the clearing system, and confirms it. A confirmation
  // of more than was released is refused, and moves nothing in its books.
  async returnReleased(ref: Hex, amount: bigint): Promise<Outcome> {
    const { reserve } = this.bank.contracts
    const message = { ref, amount, settledAt: await this.bank.now(), documentHash: keccak256(toBytes(`return ${ref} ${amount}`)) }
    const signature = this.bank.signer.signAsPartner(partnerKey.custodian, {
      domain: this.reserveDomain(),
      types: { ReturnConfirmation: returnFields },
      primaryType: 'ReturnConfirmation',
      message,
    } as never)
    const outcome = await this.bank.relay(
      'partner adapter',
      'partner',
      `relay the custodian's return of ${ref.slice(0, 10)} from the reserve`,
      this.bank.call('StablecoinReserve', reserve, 'confirmReturn', [message, signature]),
    )
    if (outcome.ok) {
      const time = await this.clearing.settleDelivery(amount)
      this.returned.push({ time, amount })
    }
    return outcome
  }

  private reserveDomain() {
    return { name: 'StablecoinReserve', version: '1', chainId: this.bank.chain.chainId, verifyingContract: this.bank.contracts.reserve }
  }

  // The day's holdings statement as of `asOf`, which finance relays to be compared with the ledger's
  // securities at that time.
  async statement(asOf: bigint): Promise<Outcome> {
    const figure = await this.bank.read('Attestations', this.bank.contracts.attestations, 'figure', [Ledger.Securities])
    const partner = { key: partnerKey.custodian, account: Ledger.Securities, kind: 'semt.002', by: 'the custodian' }
    return relayStatement(this.bank, partner, figure.sequence + 1n, this.holding(asOf), asOf)
  }
}
