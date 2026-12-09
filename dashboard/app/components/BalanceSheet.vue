<script setup lang="ts">
import { computed } from 'vue'
import { Accounts, ratios, type BankState } from '~/composables/useBank'
import { age, hkd, MIN_CAPITAL, MIN_LIQUIDITY } from '~/lib/money'
import { incomeStatement, type Line } from '~/lib/story'

// Assets against deposits and equity, the two ratios against their minimums, and the age of each attested
// figure: the clearing system's statement of the settlement account and the latest cash count. A figure
// that did not match the ledger is marked, and the rows a selected story line moved are highlighted. Below
// it, the income statement over the run so far. See docs/architecture.md#dashboard.
const props = defineProps<{ state: BankState | undefined; lines: Line[]; moved: number[] }>()

type Account = (typeof Accounts)[number]
interface Row {
  name: string
  account: Account
  amount: bigint
  // How long ago the figure was attested, and whether it matched the ledger.
  attested?: { age: string; matched: boolean }
  // A part of the row worth naming, such as the savings within deposits.
  part?: string
}

// The latest count at each place, and the newest of them.
const counts = computed(() => {
  const latest = new Map<string, { time: bigint; matched: boolean }>()
  for (const line of props.lines)
    for (const e of line.events)
      if (e.name === 'CashCounted') latest.set(String(e.args.location), { time: BigInt(line.time), matched: e.args.matched === true })
  if (!latest.size) return undefined
  const all = [...latest.values()]
  return { time: all.reduce((t, c) => (c.time > t ? c.time : t), 0n), matched: all.every((c) => c.matched) }
})

const sheet = computed(() => {
  const s = props.state
  if (!s) return undefined
  const l = s.ledger
  const statement = s.statement && { age: age(s.statement.asOf, s.time), matched: s.statement.matched }
  const count = counts.value && { age: age(counts.value.time, s.time), matched: counts.value.matched }
  const row = (name: string, account: Account, amount: bigint, attested?: Row['attested']): Row => ({ name, account, amount, attested })
  return {
    assets: [
      row('Settlement account', 'Settlement', l.Settlement, statement),
      row('Cash', 'Cash', l.Cash, count),
      row('Liquid securities', 'Securities', l.Securities),
      row('Loans', 'Loans', l.Loans),
      row('Loan loss allowance', 'Allowance', l.Allowance),
      row('Reserve surplus', 'ReserveSurplus', l.ReserveSurplus),
      row('Due from reserve', 'DueFromReserve', l.DueFromReserve),
    ],
    liabilities: [
      { ...row('Deposits', 'Deposits', -l.Deposits), part: s.savings ? `of which savings ${hkd(s.savings)}` : undefined },
      row('Equity', 'Equity', -l.Equity),
    ],
    ratios: ratios(l),
  }
})

const income = computed(() => incomeStatement(props.lines))

const movedRows = computed(() => new Set(props.moved.map((i) => Accounts[i])))
</script>

<template>
  <section v-if="sheet" aria-label="Balance sheet">
    <div class="sides">
      <table>
        <caption>Assets</caption>
        <tr v-for="r in sheet.assets" :key="r.name" :class="{ moved: movedRows.has(r.account), differs: r.attested?.matched === false }">
          <th scope="row">
            {{ r.name }}
            <small v-if="r.attested">{{ r.attested.matched ? 'attested' : 'differs, attested' }} {{ r.attested.age }} ago</small>
          </th>
          <td class="money">{{ hkd(r.amount) }}</td>
        </tr>
        <tr class="total">
          <th scope="row">Total</th>
          <td class="money">{{ hkd(sheet.ratios.totalAssets) }}</td>
        </tr>
      </table>
      <table>
        <caption>Liabilities and equity</caption>
        <tr v-for="r in sheet.liabilities" :key="r.name" :class="{ moved: movedRows.has(r.account) }">
          <th scope="row">
            {{ r.name }}
            <small v-if="r.part">{{ r.part }}</small>
          </th>
          <td class="money">{{ hkd(r.amount) }}</td>
        </tr>
        <tr class="total">
          <th scope="row">Total</th>
          <td class="money">{{ hkd(sheet.ratios.totalLiabilities) }}</td>
        </tr>
      </table>
    </div>
    <table class="income">
      <caption>Income statement, this run</caption>
      <tr>
        <th scope="row">Loan interest</th>
        <td class="money">{{ hkd(income.interest) }}</td>
      </tr>
      <tr>
        <th scope="row">Savings interest</th>
        <td class="money">{{ hkd(-income.savingsInterest) }}</td>
      </tr>
      <tr>
        <th scope="row">Loan loss charges</th>
        <td class="money">{{ hkd(-income.lossCharges) }}</td>
      </tr>
      <tr class="total">
        <th scope="row">Net income</th>
        <td class="money">{{ hkd(income.net) }}</td>
      </tr>
    </table>
    <p class="note">
      Capital {{ sheet.ratios.capital.toFixed(2) }}% (minimum {{ MIN_CAPITAL }}%) · liquidity {{ sheet.ratios.liquidity.toFixed(2) }}% (minimum
      {{ MIN_LIQUIDITY }}%)
      <template v-if="state?.statement"> · the settlement figure is {{ state.statement.current ? 'current' : 'not current' }}</template>
      <template v-if="state?.reserve"> · the stablecoin outstanding, {{ hkd(state.reserve.supply) }}, and its reserve are kept apart, off this sheet</template>
      <template v-if="moved.length"> · highlighted: the rows the selected line moved</template>
    </p>
  </section>
</template>

<style scoped>
.sides {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

caption {
  text-align: left;
  font-weight: 600;
  padding-bottom: 2px;
}

th {
  text-align: left;
  font-weight: 400;
}

td {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.total {
  border-top: 1px solid var(--ui-border);
  font-weight: 600;
}

small {
  display: block;
  color: var(--ui-text-muted);
  font-size: 11px;
}

.moved {
  background: var(--ui-bg-elevated);
  outline: 2px solid var(--ui-text-highlighted);
  outline-offset: -2px;
}

.differs th,
.differs td,
.differs small {
  color: var(--ui-error);
}

.income {
  margin-top: 12px;
}

.note {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--ui-text-muted);
}
</style>
