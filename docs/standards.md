# Standards and contracts

The rule: adopt a standard where it is widely used and replaces code that would otherwise be written here. Write only bank-specific logic.

OpenZeppelin Contracts is the single base (pinned at v5.7.0, MIT licence), with a few pieces from the OpenZeppelin community library (pinned at commit `2add94e`, which builds against v5.7.0). The contracts named below were read in source to confirm what they do, except where marked "not yet read".

## Used

### Access and governance

| Need | Standard or contract | Library | Notes |
|---|---|---|---|
| Role required per function | `AccessManager`, `AccessManaged` | Main | Roles are numbers scoped per contract function, each with its own admin and optional delays |
| Branch scoping | `AccessManager` roles | Main | "Teller at branch 1" is its own role; a branch manager grants only their own branch's roles, through the staff roles module. See [roles](roles.md#access-manager-roles). |
| Time lock on high-risk changes | `TimelockController` | Main | Sits behind the officers' multi-signer account |
| Immediate stop | `Pausable`, `ERC20Pausable` | Main | |

### Tokens

The deposit token and the stablecoin share one base, so accounts, limits, freezes and tooling treat them alike. They differ only in what may create them.

| Need | Standard or contract | Library | Notes |
|---|---|---|---|
| Token | ERC-20: `ERC20`, `ERC20Burnable` | Main | Standard tooling works unmodified |
| Customer-signed movement submitted by a teller or ATM | EIP-3009: `ERC20TransferAuthorization` | Main | One-use number and validity window. Accepts signatures from smart accounts. |
| Typed, readable signatures | EIP-712: `EIP712` | Main | Lets a signer see the meaning of what is signed |
| Freezes, allow-list, block-list and movement without the holder's signature | ERC-7943: `ERC20uRWA` | Community | One contract for all three, built on `ERC20Freezable` and `ERC20Restricted`. The standard is final. See the notes below. |
| Channel and customer-set limits | A daily counter | Written here | One counter per key, reset at midnight Hong Kong time as a bank's daily limits are; the key is the account and the channel. See [daily limits](#written-here). |

What reading `ERC20uRWA` settled:

- **Allow-list.** The default is a block-list. Overriding `canTransact` to require an explicit allow makes it an allow-list, as the contract's own comment shows. Bank-owned accounts and the savings vault must be on it too.
- **Who may force a transfer or freeze** is left to two hooks, `_checkEnforcer` and `_checkFreezer`, which are wired to the access manager here.
- **A forced transfer cuts through a freeze.** It skips the sender's restriction and lowers the frozen amount to fit. That is right for a dispute reversal and wrong for a paper instruction, so the paper and support modules check the unfrozen balance themselves before calling it.
- **The recipient is still checked.** A forced transfer to an account that is not allow-listed fails.
- **One frozen amount per account, overwritten on each call.** It cannot tell a compliance hold from a dispute hold, and two staff setting it at once would race. A small register of named holds, written here, sets the token's figure to their sum.
- **Operational holds are not freezes.** An ATM withdrawal or a pending payment moves the amount to a bank-owned pending account under the customer's own authorisation, and returns it on failure.
- **A forced transfer from the zero address creates tokens**, because it takes the mint path. Both tokens and the savings shares refuse it, so only the ledger creates money.
- **Mint and burn are not provided** and must apply the same checks. Burning from a frozen or blocked account goes through a forced transfer to a bank-owned account first.
- **It needs transient storage**, so the chain must run the Cancun rules or later and Solidity 0.8.26 or later.
- **Savings shares need the same treatment**, or a freeze or dispute reversal could not reach money a customer has moved into the savings account. The savings vault's share token takes the same extension, with the deposit token's allow-list. A hold in money freezes the shares that withdrawing it would take, and the vault's withdrawal limits count only unfrozen shares.

| Token | What may create it | Standard or contract | Library | Notes |
|---|---|---|---|---|
| Deposit token | A balanced entry in the general ledger | Written here | | Creation and destruction are open only to the ledger contract |
| Stablecoin | Conversion from a deposit, within the reserve | `ERC20Collateral` and `ERC20uRWA`, with the daily counter for the daily issuance cap | Community, main | Refuses issuance above a reported collateral figure, and when that figure is stale. The reserve module reports the custodian's confirmed reserve to it; see [open question 33](plan.md#open-questions). Freezes, the allow-list and the pause follow the deposit token's, as the savings shares do. |

Withdrawals and outgoing payments use the same signed authorisation as transfers: the customer authorises a transfer to a bank-owned account, and the ledger destroys the tokens from there.

### Products

| Need | Standard or contract | Library | Notes |
|---|---|---|---|
| Savings account | ERC-4626: `ERC4626` | Main | A vault of deposit tokens; shares grow in value as the bank pays interest in. Shares are not transferable between holders. A share offset of six decimals guards against a first saver inflating the share price. |
| Standing orders | The customer's own signed setup, with an ERC-20 allowance for its payments, as loan instalments are taken | Written here | No widely used standard fits a recurring payment under a mandate; an EIP-712 mandate checked on each payment was set aside, see [open question 30](plan.md#open-questions) |

### Accounts and signatures

| Need | Standard or contract | Library | Notes |
|---|---|---|---|
| Account with several devices | `Account`, `MultiSignerERC7913` | Main | Mixed signer types with a threshold; covers corporate signing mandates. Signer changes are open to the account itself and to the recovery module. |
| Passkey devices and chip cards | WebAuthn and P-256: `ERC7913WebAuthnVerifier`, `ERC7913P256Verifier`, `WebAuthn`, `P256` | Main | Registered on the multi-signer account through the two verifiers, the only ones it accepts. User verification is required; synced passkeys are accepted; the requesting site is not checked. Uses the P-256 precompile where the chain has one, and a Solidity fallback otherwise. |
| Signature checks for smart accounts | ERC-1271, ERC-7913: `SignatureChecker` | Main | Also checks partners' signatures on payment messages and statements, through `ERC7913P256Verifier` by default or `ERC7913RSAVerifier` |
| Bank-owned accounts controlled by a role | `RoleAccount`, `SignerAccessManaged` | Community | Control follows role membership live; each signature names the individual |
| An account's own calls, relayed | ERC-7821 batch, signed with EIP-712 | Written here | The library's `ERC7821` has no field for a signature, so the multi-signer account takes a batch with its signers' signature over the batch and a one-use number, and the submission service relays it. Staff and the governance officers act this way. |

Accounts built on `Account` are compatible with ERC-4337, though the bundler flow is not used here.

### Outside the contracts

| Need | Standard or tool |
|---|---|
| Chain | Any EVM chain with the Cancun rules: a local single-process chain, and Base Sepolia for the public deployment. See [network](architecture.md#network). |
| Explorer | The public chain's own block explorer |
| Indexing | At milestone 2 the control service's timeline; a standard indexing framework for the public replay at milestone 6. See open question 23 in the [plan](plan.md#open-questions). |
| Dashboard | Nuxt with Vue and Nuxt UI for the panels and controls, the bank map in Three.js through TresJS, and viem to read the chain |
| Services | TypeScript run by Node with its type stripping, in the pnpm workspace under `services/`, with viem for the chain and `@noble/curves` for the P-256 keys the signer holds |
| Payment messages and statements | ISO 20022 message shapes and field names. On chain, partners sign an EIP-712 struct of the fields the contracts act on, with the hash of the full message. |

## Written here

1. **General ledger.** Double-entry accounts for assets, liabilities and equity; the only contract that may create or destroy deposit tokens; the history of the balances held off chain; the loss allowance; the capital and liquidity ratios.
2. **Operations.** Cash deposit and withdrawal with the ATM hold and confirmation, cash moved between the vault, drawers and the ATM, and cash counts, each move and count under the vault custodian and a supervisor.
3. **Payments.** Payments in and out through the clearing system, the check of its signature on each credit and rejection, registered payees, the queue when the settlement account is short, suspense, mandates for standing orders.
4. **Assisted operations.** Acting on a paper instruction at a branch, with the approval ladder and the slip hash recorded.
5. **Other bank-initiated movement.** Support moves between a customer's own accounts and dispute reversal, each wired to the forced transfer. Also the register of named holds behind the token's single frozen amount.
6. **Account recovery.** The one module allowed to change a customer account's signers, and nothing else.
7. **Second-person approval.** Amount-based, with the approver required to differ from the maker.
8. **Rates and interest.** Bank-set savings, loan and loss allowance rates, proposed by treasury or risk and applied by governance; paying savings interest into the vault.
9. **Lending.** The lending guard, the only path that posts a drawdown; loans that create deposit tokens through the ledger, instalments, arrears and the loan status the allowance follows, write-off.
10. **Stablecoin conversion and reserve bookkeeping.** Conversion at par both ways, confirmed reserve at the custodian, buffer, funds in transit, funds due back after redemptions, the bank's surplus, excess-only withdrawal, and the function that reports the reserve to the mint guard.
11. **Partner keys.** The register of partners' signing keys that the payments module and the attested figures contract check against.
12. **Attested figures.** Partners' signed statements of the assets held off chain, each compared with the ledger's balance at its date, and whether each figure is current.
13. **Daily limits.** A counter per account and channel that resets at midnight Hong Kong time, worked out from block time, behind every daily limit and the daily issuance cap.
14. **Scheduled work.** Trigger-only entry points that run what is due once per period, catching up any periods missed, and the business day the contracts read, worked out from block time.

## Considered and not used

| Standard or project | Why not |
|---|---|
| **A stablecoin as the only money** | The earlier design. A fully reserved token cannot be created by lending, so the result is a payment account beside a lender, not a bank. The stablecoin is kept as a product beside the deposit. |
| **A tokenised deposit with the balance sheet kept off chain** | A bank record on a chain, backed by books the chain cannot see. The general ledger is put on chain instead, with only the assets held outside it taken on attestation. |
| **Algorithmic interest rates and floating-yield vaults** | The bank sets its savings and loan rates as business decisions and stands between depositors and borrowers. |
| **ERC-7540 notice period on savings withdrawals** | The savings vault holds the deposit tokens themselves, so a withdrawal never waits on the vault. Liquidity is managed for the bank as a whole, at the settlement account. |
| **ERC-4337 bundler flow** | Solves paying gas for others through an open market of relayers. The submission service already relays every signed request and pays its gas, and a second relay makes "who signed" and "why refused" harder to show. Can be added later without changing accounts. |
| **Hyperledger Besu, permissioned, with QBFT consensus** | The usual choice for a bank's own chain, with balances private to the bank and validators at its own sites. A production bank would likely choose it, mainly for ledger privacy. Nobody would deploy this demo on one, and a public deployment lets a reviewer check it from a link without running anything. |
| **Verifiable credentials and credential exchange (OpenID4VC)** | Not yet widely used in bank production systems. Adds an issuer service and a second source of truth for roles. |
| **DID documents, methods and resolvers** | Interoperability with outside wallets is never exercised in a closed simulation. |
| **Safe smart accounts** | More widely deployed for institutional custody, and a sound production alternative. Not used so that accounts, token and access share one base. |
| **ERC-3643 permissioned token** | Bundles identity checks, freezing and forced transfers, but is large and built around securities. A candidate for a bond expansion. |
| **`AccessManager` scheduling as the approval engine** | It provides "wait, and a guardian may cancel", not "a second person must approve", and cannot vary by amount. Used for governance delays only. |
| **Limits keyed by the device that signed** | A multi-signer account treats its signers as equal, so the contracts would need glue to learn which one signed. The channel that submitted the request is already known on chain, and limits are keyed by it. |
| **`RateLimiter` for daily limits** | It offers a rolling window and a refilling bucket, and a bank's daily limits reset at midnight. A sliding window keyed by the day would give the same cap, but appends a checkpoint on every use. |
| **`MultiSignerERC7913Weighted` for device tiers** | Weights count towards the signing threshold only and say nothing about amounts. |
| **`ERC20Custodian`** | Marked deprecated in favour of `ERC20Freezable`. |

## For later: cross-chain

Not in scope; recorded so the core does not rule it out. The design and the approaches set aside are in the [plan](plan.md#cross-chain).

| Need | Candidate | Notes |
|---|---|---|
| The bank's own token issued and burned on a second chain | ERC-7802 bridgeable token: `ERC20Bridgeable`, `ERC20Crosschain` | In OpenZeppelin's main library; not yet read |
| Carrying the bank's burn attestations between chains | ERC-7786 gateway interface | In OpenZeppelin; not yet read. Its adapters target public networks, so a local relayer with several attesters would sit behind the same interface. |
| Cap on movement per period in each direction | `RateLimiter` | A rolling window suits a bridge's cap, which follows no business day |
| Swapping two banks' tokens on a shared chain | A single-transaction swap | No standard needed; both tokens are ERC-20 on one ledger |
| Besu interoperability in production | Hyperledger Cacti | Named, not used |

## Maturity

| Piece | Status |
|---|---|
| `AccessManager`, `TimelockController`, `ERC20` and its main extensions, `ERC4626`, `EIP712`, `SignatureChecker`, `Pausable` | Main library, long established |
| `Account`, `MultiSignerERC7913`, `ERC7913WebAuthnVerifier`, `ERC20TransferAuthorization` | Main library, recent additions |
| `ERC20Collateral`, `ERC20uRWA` with `ERC20Freezable` and `ERC20Restricted`, `RoleAccount`, `SignerAccessManaged` | Community library: less reviewed, may change; pinned by commit, with [compatibility tests](../test/compat/Spike.t.sol) to rerun on any bump |

`ERC20Collateral` compares supply with the reported figure at exactly 100% and takes its freshness window at deployment. The buffer is handled by what the reporting function returns: the custodian's figure includes it. The stablecoin overrides `liveness` to read a window governance sets, and the check runs after the mint, so a refusal undoes the whole conversion, the deposit tokens destroyed included.

## Prior art

Repositories reviewed for ideas. None combines a retail bank ledger, role and device control, role-playing agents and a plain-language dashboard.

| Repository | Worth taking |
|---|---|
| [sygnumbank/sba-deposit-token](https://github.com/sygnumbank/sba-deposit-token) | Tenancy model: a manager can add and remove people only within their own organisation |
| [jessedh/t3](https://github.com/jessedh/t3) | Document templates: role authority matrix with conflict pairs, compliance matrix, single-key exposure inventory |
| [circlefin/stablecoin-evm](https://github.com/circlefin/stablecoin-evm) | Production use of EIP-3009 and a minting hierarchy with per-minter allowances |
| [paxosglobal/usdp-contracts](https://github.com/paxosglobal/usdp-contracts) | Published audit reports |
| [rohanshinde24/LedgerFlow](https://github.com/rohanshinde24/LedgerFlow) | The principle that an agent proposes and deterministic code decides; a scripted stand-in for the model |
| [hyperledger-iroha/iroha](https://github.com/hyperledger-iroha/iroha) | The ledger behind Cambodia's Bakong, the closest production system to this design |
