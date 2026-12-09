<script setup lang="ts">
import { computed } from 'vue'
import type { BankState } from '~/composables/useBank'
import type { Reserve } from '@bank/services/state'
import { age, hkd } from '~/lib/money'

// The stablecoin and its reserve at the custodian, kept apart from the bank's books: what is outstanding,
// the reserve the custodian last confirmed and how old that is, the reserve the bank recorded as it sent and
// took back funds, and the bank's own share of it on the ledger. Funds in transit are what the bank sent
// since the confirmation; they are issued against the buffer, and the next confirmation restores it. See
// docs/architecture.md#the-stablecoin and open questions 32 to 35 in docs/plan.md.
const props = defineProps<{ state: BankState | undefined }>()

const panel = computed(() => {
  const s = props.state
  const r = s?.reserve
  if (!s || !r) return undefined
  const confirmed = r.confirmedAt > 0n
  // What the bank recorded sending since the date the custodian confirmed, net of what came back since.
  const sent = r.recorded - r.recordedAtConfirmation
  return {
    rows: [
      { name: 'Stablecoin outstanding', amount: r.supply },
      { name: 'Reserve confirmed by the custodian', amount: r.confirmed, note: confirmation(r, s.time), differs: confirmed && !r.matched },
      { name: 'Funds in transit', amount: sent > 0n ? sent : 0n, note: 'sent since the confirmation, net of returns' },
      { name: 'Reserve recorded', amount: r.recorded },
      { name: 'Buffer: the bank’s surplus in it', amount: s.ledger.ReserveSurplus, note: `target ${hkd(r.bufferTarget)}` },
      { name: 'Due back from the reserve', amount: s.ledger.DueFromReserve, note: 'released by redemptions, not yet returned' },
    ],
    issuance: issuance(r),
    stopped: r.stale || r.headroom === 0n,
  }
})

function confirmation(r: Reserve, now: bigint): string {
  if (r.confirmedAt === 0n) return 'not yet confirmed'
  return `${r.matched ? 'matched' : 'differs'}, ${age(r.confirmedAt, now)} ago`
}

function issuance(r: Reserve): string {
  if (r.confirmedAt === 0n) return 'Not open: no confirmation yet'
  if (r.stale) return 'Stopped: the custodian’s confirmation is stale'
  if (r.headroom === 0n) return 'Stopped: the buffer is used up by funds in transit'
  return `Open for ${hkd(r.headroom)} more`
}
</script>

<template>
  <section aria-label="Stablecoin reserve" class="text-[12px]">
    <p v-if="!panel" class="text-muted">This bank has no stablecoin.</p>
    <template v-else>
      <table>
        <tr v-for="r in panel.rows" :key="r.name" :class="{ differs: r.differs }">
          <th scope="row">
            {{ r.name }}
            <small v-if="r.note">{{ r.note }}</small>
          </th>
          <td class="money">{{ hkd(r.amount) }}</td>
        </tr>
      </table>
      <p class="issuance" :class="{ stopped: panel.stopped }">Issuance: {{ panel.issuance }}</p>
      <p class="note">The stablecoin and its reserve stay in their own book. The balance sheet carries only the bank’s own: the buffer and funds due back.</p>
    </template>
  </section>
</template>

<style scoped>
table {
  width: 100%;
  border-collapse: collapse;
}

th {
  text-align: left;
  font-weight: 400;
}

td {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

small {
  display: block;
  color: var(--ui-text-muted);
  font-size: 11px;
}

.differs th,
.differs td,
.differs small {
  color: var(--ui-error);
}

.issuance {
  margin: 8px 0 0;
  font-weight: 600;
}

.issuance.stopped {
  color: var(--ui-warning);
}

.note {
  margin: 6px 0 0;
  color: var(--ui-text-muted);
}
</style>
