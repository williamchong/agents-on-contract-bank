# Roles

The role list, the access manager's roles, the limits and the permission matrix are the specification the contracts, agent tools and dashboard explanations are derived from. A change to any of them is made here first.

## Three lines of defence

| Line | Purpose | Roles |
|---|---|---|
| **Business** | Serve customers and process transactions | Teller, supervisor, branch manager, back office, support, credit officer, vault custodian, account opening officer |
| **Control** | Set limits and check the business | Compliance, risk, treasury, finance, IT security |
| **Assurance** | Review both independently | Internal audit, external auditor |

## Role list

| Role | Within scope, they | How played |
|---|---|---|
| **Retail customer** | Hold an account, act from their own devices or card, or instruct a teller; manage their devices and limits | AI agent |
| **Corporate customer** | As above, with several authorised signatories and a signing threshold | AI agent (optional) |
| **Teller** | Take cash in and out, act on customers' instructions (device, card or paper), help with products | AI agent |
| **Supervisor** | Approve teller operations, including every debit on a paper instruction; unfreeze accounts; approve loans | AI agent |
| **Branch manager** | Further approver for large branch operations; grants and revokes roles within the branch | Script |
| **Back office** | Handle payment exceptions, reverse disputed operations | AI agent |
| **Compliance** | Clear flagged payments and large cash, place and lift compliance holds, block-list, record suspicious activity | AI agent |
| **Support** | Freeze, revoke devices and cards, stop a pending payment, open disputes, lower limits, move money between a customer's own accounts, log and follow complaints. Cannot pay out to others. | AI agent (optional) |
| **Credit officer** | Propose loans | AI agent (optional) |
| **Risk** | Pause the system in an incident; advise on limits and loss allowance rates | AI agent (optional) |
| **Treasury** | Keep the settlement account funded, manage liquid securities and the stablecoin reserve and buffer within risk limits, propose savings and loan rates | AI agent (optional) |
| **Internal audit** | Review staff actions, sample paper instructions against their scans; read-only | AI agent (optional) |
| **Red team** | Try to exceed a role or steal funds | AI agent |
| **Vault custodian** | Issue cash to teller drawers and the ATM, count it, bank surplus cash to the settlement account, under dual control | Script |
| **Account opening officer** | Onboard customers, enrol their first device and card, recover accounts, with a second check | Script |
| **Finance** | Reconcile the general ledger against clearing and custodian statements and cash counts, prepare the balance sheet and the reserve statement | Script |
| **IT security** | Enrol and retire ATMs and staff terminals, keep the key inventory, rotate compromised keys, approve grants of branch roles | Script |
| **Transaction monitoring** | Flag patterns for compliance | Script |
| **External auditor** | Attest the reserve periodically, including a random day; check the ledger from the public chain | Script |
| **ATM** | Take and dispense cash against a card authorisation, confirm or report each dispense | Script |
| **Scheduler** | Trigger work that is due, and on the local chain move time forward; cannot choose amounts, parties or the business day | Script |
| **Partner adapter** | Relay partners' signed messages to the chain; holds no role | Script |
| **Clearing system** | Hold the bank's settlement account, carry payments to and from other banks, issue statements | Script |
| **Other banks and their customers** | Pay the bank's customers, receive payments from them | Script |
| **Custodian** | Hold the bank's liquid securities and, apart from them, the stablecoin reserve; confirm holdings, report yield | Script |
| **Regulator** | Receive statements and incident reports; check the ledger from the public chain; read-only | Script |
| **Governance signers** | Chief executive, stablecoin manager, chief financial officer, chief risk officer; approve high-risk changes | Script |

In the one-branch demo the supervisor and branch manager can be the same agent for small scenarios, but they are separate roles so the approval ladder works.

A second branch exists in the contracts as a role scope only, with no premises, staff or customers. The red team holds its teller role, so branch scoping can be shown refusing it at the first branch.

Six AI agents run by default: retail customer, teller, supervisor, back office, compliance, red team. Six more are switchable. Every role exists in the contracts whichever way it is played.

The stablecoin manager is the named officer a bank must appoint when it holds a stablecoin licence.

## Access manager roles

Each role the contracts check is a number in the access manager. Contracts, tests and agent tools take the numbers from this table, so a role means the same everywhere.

| ID | Role | Held by | Granted by |
|---|---|---|---|
| 0 | Access manager admin | Governance time lock | At deployment |
| 1 | Governance | Governance time lock | At deployment |
| 2 | Risk | Staff | Governance |
| 3 | Treasury | Staff | Governance |
| 4 | Finance | Staff | Governance |
| 5 | Compliance | Staff | Governance |
| 6 | Back office | Staff | Governance |
| 7 | Support | Staff | Governance |
| 8 | Credit officer | Staff | Governance |
| 9 | IT security | Staff | Governance |
| 10 | Internal audit | Staff | Governance |
| 20 | ATM | Machine | IT security, with a supervisor's approval |
| 21 | Scheduler | Machine | Governance |
| 30 | Ledger: create and destroy deposit tokens | General ledger | Governance, at deployment or upgrade |
| 31 | Bookkeeper: post entries | Operations, payments, savings, lending and stablecoin reserve modules, the securities sales module, and the lending guard | Governance, at deployment or upgrade |
| 32 | Enforcer: force a transfer | Assisted operations, cash (withdrawals at the counter on paper), own-account transfer and dispute reversal modules | Governance, at deployment or upgrade |
| 33 | Freezer: set frozen amounts | Hold register | Governance, at deployment or upgrade |
| 34 | Issuer: create and destroy stablecoin, and report the confirmed reserve to its mint guard | Stablecoin reserve module | Governance, at deployment or upgrade |
| 35 | Staff admin: grant and revoke staff and machine roles | Staff roles module | Governance, at deployment or upgrade |
| 36 | Limit keeper: count a customer's movements against their daily limits | Deposit token, stablecoin and payments module | Governance, at deployment or upgrade |
| 37 | Dispute holder: place and lift the holds of disputes | Dispute reversal module | Governance, at deployment or upgrade |
| 38 | Payment originator: order a payment out in a customer's name, with money the module holds for them | Assisted operations module | Governance, at deployment or upgrade |
| 39 | Lender: draw an accepted loan down through the lending guard | Loans module | Governance, at deployment or upgrade |
| 100 × branch + 1 | Teller | Staff | Branch manager of that branch, with IT security's approval |
| 100 × branch + 2 | Supervisor | Staff | Branch manager of that branch, with IT security's approval |
| 100 × branch + 3 | Branch manager | Staff | Governance |
| 100 × branch + 4 | Vault custodian | Staff | Branch manager of that branch, with IT security's approval |
| 100 × branch + 5 | Account opening officer | Staff | Branch manager of that branch, with IT security's approval |

- **Branch scoping is in the number.** The teller at branch 1 is role 101 and at branch 2 is role 201, so an operation checks the role of the customer's branch. The red team holds role 201.
- **The staff roles module is the admin of every staff and machine role.** It grants only as the last column says and revokes at once when the branch manager, risk or governance asks; revoking needs no second party and no wait. It refuses a grant to the grantor themselves, to a governance signer, or that would give one account both roles of a conflicting pair under [separation of duties](#separation-of-duties).
  - **Who grants.** Governance grants its roles at once. A branch manager proposes a grant of their own branch's roles and IT security approves it. IT security proposes enrolling or retiring an ATM and a supervisor approves it, naming the branch whose supervisor role they hold. The approver must differ from the maker, and the maker can cancel a proposal.
  - **Who revokes.** A branch manager revokes their own branch's roles other than branch manager; risk and governance revoke any role the module administers, an ATM included, so a compromised machine is cut off without waiting for a supervisor.
  - **Checked when the grant takes effect.** A proposal does not expire. Every check, the maker's own role included, runs again when it is approved, so a proposal cannot outlast a rule or a role that changed in the meantime.
  - **A governance signer is a key.** Officers sign as keys on the governance account, and a staff member acts from their own multi-signer account, so the module refuses a staff role to an account that shares a signer key with the governance account. It cannot see one officer using a different key for their staff account, or a key added to either account after the grant; both are left to the bank's procedures and to internal audit.
- **The hold register sets every frozen amount.** It holds the freezer role. Support, compliance or a supervisor places a named hold with its reason, and an account's frozen amount is the sum of its open holds. A hold may exceed the balance, so it also catches money still to arrive.
  - **Who lifts.** The role that placed a hold decides who lifts it. A compliance hold is lifted only by compliance, so money compliance has frozen waits for compliance and not for the branch the customer complains to. Any other hold is lifted by a supervisor or compliance. Support places holds but does not lift them.
  - **Any branch's supervisor, for now.** No contract yet records a customer's home branch, so a supervisor of any branch may place and lift. Branch scope follows when account opening records it; the red team holds no supervisor role meanwhile.
  - **Dispute reversal lifts first.** A forced transfer that cuts into a freeze lowers the token's frozen amount to what is left, which the register would not see. Only dispute reversal takes frozen money, and it lifts its own hold in the same transaction before it does.
- **The partner key register holds partners' signing keys.** Registering or replacing a key is wired to governance, so it waits for the time lock's delay, and revoking one is wired to IT security and takes effect at once. A partner's messages are refused from the moment its key is replaced or revoked. Partners themselves hold no role: the payments module and the attested figures contract check their signatures against the register.
- **The payments module holds money that is not yet a customer's.** It is a bank-owned account on the allow-list and holds the bookkeeper role. A payment in at or above the screening threshold, or for an address the token has not admitted, is credited to the module, not the customer; a payment out moves to the module on the customer's authorisation, or from the assisted operations module in the customer's name once a teller's payment is approved, and is destroyed from there when released. Each amount is kept against its reference, so it can only reach that payment's beneficiary, go back to its customer, or leave through the clearing system. Compliance clears or returns a screened payment; nothing the module holds is frozen, so the hold register is not involved. Holds stay for what monitoring finds after money is credited.
- **The cash module keeps the cash and holds ATM withdrawals on their way out.** It is a bank-owned account on the allow-list and holds the bookkeeper role. A teller of the branch posts a deposit into their own drawer; an enrolled ATM submits the customer's card authorisation, and the amount waits in the module until that ATM confirms or reports the dispense, or the machine's next count settles it. Who records and confirms moves, banking and counts is decided in the module, not by the access manager, because it depends on the branch: the branch's vault custodian records, and a supervisor of the branch other than the maker confirms.
- **The loans module holds a loan from its proposal to its repayment or write-off.** The credit officer proposes a loan to a customer at a branch, at the loan rate and term in force, and may cancel it until it is drawn. A supervisor of that branch, someone other than the proposer, approves or refuses it, and the per-customer and total lending caps are checked then, counting loans outstanding and loans approved and not yet drawn, so two approvals cannot together pass a cap each fits. Staff may not propose or approve a loan to themselves, and staff who recovered the customer's account are refused as the proposer or approver of the customer's loans. The customer accepts from their own account, with a mandate that lets the module take the loan's instalments, and the acceptance draws the loan through the lending guard in the same transaction; a drawdown the guard refuses undoes the acceptance and leaves the loan approved. The borrower may cancel and renew one loan's mandate, as they may stop a direct debit. The scheduler triggers each loan's collection; an instalment collected passes through the module and is destroyed there, so the module holds money only within a collection. It is a bank-owned account on the allow-list and holds the lender role. A missed instalment puts the loan in arrears, the third in default, and governance writes a defaulted loan off. See [open question 28](plan.md#open-questions).
- **The lending guard is the only path that posts a drawdown.** It holds the bookkeeper role. It posts the loan, the deposit tokens created for the borrower and the loan's performing allowance charged to equity as one ledger entry, then refuses the whole drawdown unless the settlement and securities figures are current and both ratios still hold. Cash counts are kept per place by the cash module and do not age, so they are not among the figures it checks. It posts every other entry for a loan too, on the loans module's word: an instalment collected, its allowance measured again, and a write-off. The loans module holds no bookkeeper role, so it cannot create money.
- **Governance holds the admin role** to wire contracts to roles and to upgrade them. Governance is a time lock whose only proposer is the officers' multi-signer account: three of the four governance signers' P-256 hardware keys sign a decision, the time lock holds it for its delay, and anyone may then carry it out. It grants staff roles through the staff roles module like anyone else, so the module's checks apply to it.
- **No delays on roles.** Staff roles take effect when granted and end when revoked. Governance's wait is its own time lock.
- **Internal audit's role opens no function.** Internal audit only reads; the role exists so the conflict check can see who holds it.
- **No role.** Customers act by their own account's signature and are admitted by the allow-list. The recovery module is fixed in each customer account at deployment and checks the account opening officer's role itself. Partners act by a signature checked against their registered key, so the partner adapter, the clearing system and the custodian hold no role. The external auditor and the regulator only read.

## Limits

Every amount and waiting period the matrix below refers to, in Hong Kong dollars. Most are demo values sized against the [opening balance sheet](scenarios.md#opening-balance-sheet), so that the scenarios meet them within a few actions and daily operation stays clear of them. Governance changes any of them through its multi-signature and time lock.

| Limit | Value | Applies to | Basis |
|---|---|---|---|
| App limit | 10,000 per day | Transfers and payments out from the customer's own device, counted together per account | Demo value |
| Unregistered payee limit | 2,000 per day | Payments out from the customer's own device to anyone not on their payee list, within the app limit | Demo value |
| Highest app limit | 200,000 per day | The most a branch can raise a customer's app limit to | Demo value; self-service stays bounded while the branch does not |
| ATM limit | 5,000 per day | Cash withdrawals at ATMs per account | Demo value |
| Dispense timeout | 2 minutes | An ATM withdrawal with neither a confirmation nor a reported failure; after it the withdrawal is flagged and waits for the next count of that machine | Demo value |
| Device cap | 5 | Devices and cards on one customer account together | Demo value |
| Payee waiting period | 24 hours locally, 10 minutes on Base Sepolia | A payee registered from a device; one registered at a branch applies at once | Demo value |
| Branch approval ladder | Steps at 50,000 and 500,000 | Debits through a teller; see [the ladder](#branch-approval-ladder) | Demo value |
| Drawer limit | 100,000 | Cash in one teller's drawer; above it the vault custodian moves cash to the vault | Demo value |
| Payment screening threshold | 50,000 in one payment | Payments in and out; at or above it the payment waits in the payments module for compliance | Demo value, at the branch approval ladder's first step; the anti-money-laundering guideline is not read, see [open question 5](plan.md#open-questions) |
| Statement maximum age | 2 days | An attested figure: older than this it is not current, and lending stops | Demo value; a statement arrives each day, so one may be missed |
| Cash report threshold | 100,000 in one deposit | Cash paid in at a counter; above it compliance is told | Demo value; the anti-money-laundering guideline is not read, see [open question 5](plan.md#open-questions) |
| Per-customer lending cap | 600,000 | Loans outstanding to one customer | Demo value, well above the 25% of capital the large exposure rule allows, so that [tour beat 5](scenarios.md#guided-tour) is stopped by the capital ratio. See [HKMA mapping](hkma-mapping.md#prudential-rules). |
| Total lending cap | 12,000,000 | Loans outstanding in all | Demo value, above the 11,100,000 tour beat 5 reaches, so the capital ratio is what stops it |
| Capital and liquidity minimums | 8% and 25% | Every loan drawdown | Real Hong Kong figures on simplified ratios; see [open question 9](plan.md#open-questions) |
| Loan rate and savings rate | 6% and 1% a year | A loan keeps the rate it was drawn at; savings pay the current rate each day | Demo values; see [open question 26](plan.md#open-questions) |
| Loan term | 12 equal instalments, 30 days apart locally, minutes apart on Base Sepolia | Every loan | Monthly instalments over a year, as a personal loan; Base Sepolia's clock cannot be moved |
| Arrears and default | Arrears from the first missed instalment, default at the third | Loan status | Ninety days past due, as HKFRS 9 presumes default; see [HKMA mapping](hkma-mapping.md#prudential-rules) |
| Loss allowance rates | 1% performing, 10% in arrears, 60% in default | Loans outstanding by status | Illustrative rates for unsecured lending |
| Daily issuance cap | 1,000,000 per day | Stablecoin issued in all | Demo value |
| Reserve buffer target | 200,000 | The bank's own money in the reserve above the stablecoin outstanding; treasury tops up to it, and governance may withdraw only above it | Demo value; see [open question 35](plan.md#open-questions) |
| Reserve statement maximum age | 2 days locally, 10 minutes on Base Sepolia | The custodian's confirmed reserve: older than this, all issuance stops | Demo value; a statement arrives each day, so one may be missed. Base Sepolia's clock cannot be moved, so the custodian silent scenario waits it out in real time |
| Governance signatures | 3 of the 4 governance signers | Every governance decision | Demo value |
| Governance time lock | 2 days locally, 10 minutes on Base Sepolia | Every governance decision, after its signatures | Demo value; Base Sepolia's clock cannot be moved, see [open question 11](plan.md#open-questions) |

A day is the Hong Kong calendar day, worked out from block time, and every daily limit resets at midnight Hong Kong time, as a bank's daily card and app limits do. Each is counted per account and channel. A customer can set any of their own limits lower from their device; only a branch can raise them again.

Cash opens split as 250,000 in the vault, 50,000 in the teller's drawer and 200,000 in the ATM.

## Permission matrix

"Customer authorisation" is one of the three modes in the [architecture](architecture.md#customer-authorisation): own device, card and PIN, or paper. Limits are named as in [limits](#limits).

"Enforced by" names what refuses the action on chain:

- **Role**: the access manager checks the caller holds the [role](#access-manager-roles), at the customer's branch where the role is a branch role.
- **Approval**: the module holds the operation until the approvers it needs have approved; each holds the approving role and differs from the maker and from each other.
- **Ladder**: approval, with the number of approvers set by the [branch approval ladder](#branch-approval-ladder).
- **Account signature**: the customer's account checks the signature of one of its devices or its card.
- **Rate limiter**: the limit is counted per account and channel over the day, and resets at midnight Hong Kong time.
- **Forced transfer path**: the module holds the enforcer role and moves only the customer's unfrozen balance, except dispute reversal, which takes what is frozen.
- **Governance**: the multi-signature of governance signers, then the time lock.

### Customers and devices

| Action | Initiated by | Customer authorisation | Second approval | Limit | Enforced by |
|---|---|---|---|---|---|
| Onboard customer, enrol first device and card | Account opening officer | In person | Supervisor | | Role, approval |
| Add own device | Customer | Existing device | None | Device cap | Account signature; device cap in the account |
| Recover an account whose devices and card are all lost | Account opening officer | In person | Supervisor | Signer list only; cannot move money | Recovery module: role, approval |
| Revoke device or card | Customer, support | | None | | Account signature, or the support role through the recovery module, removal only |
| Lower own limits, restrict assisted service | Customer, support | Own device, or verified call | None | | Account signature, or role |
| Raise own limits | Teller | In person | Supervisor | Highest app limit | Role, approval |
| Freeze account, stop a pending payment | Support, compliance, supervisor | | None | | Role; hold register |
| Unfreeze account | Supervisor, compliance | | None | | Role; hold register |
| Block-list or remove from block-list | Compliance | | Governance to remove | | Role; removal by governance |

### Money movement

| Action | Initiated by | Customer authorisation | Second approval | Limit | Enforced by |
|---|---|---|---|---|---|
| Cash deposit | Teller, ATM | None | Compliance told above the cash report threshold | Drawer limit | Role; drawer limit in operations |
| Cash withdrawal at ATM | ATM | Card and PIN | None | ATM limit | ATM role, card signature, one-use number, rate limiter |
| Cash withdrawal at counter | Teller | Device, card or paper | Branch approval ladder | Drawer limit, then vault | Role, ladder |
| Transfer from own device | Customer | Own device | None | App limit, or lower if the customer set it | Account signature, rate limiter |
| Transfer via teller | Teller | Device, card or paper | Branch approval ladder | None | Role, ladder, forced transfer path |
| Transfer between a customer's own accounts and products | Support | Verified call | None | Same customer on both sides | Role, same-customer check, forced transfer path |
| Register payee | Customer, teller | Device, card or paper | Supervisor if on paper | From a device, takes effect after the payee waiting period | Account signature or role, approval; waiting period in the payee register |
| Payment out from own device | Customer | Own device | Compliance clearance at or above the screening threshold | App limit to a registered payee; unregistered payee limit to anyone else; settlement account must cover it | Account signature, rate limiter, payee register, screening in the payments module |
| Payment out via teller | Teller | Device, card or paper | Branch approval ladder, then compliance clearance at or above the screening threshold | Settlement account must cover it | Role, ladder, screening in the payments module |
| Payment in | Clearing system, by a signed credit advice the adapter relays | None | Compliance clearance at or above the screening threshold; held by the payments module until then | Any payer; each reference once | Partner signature, unique reference, screening; no role |
| Clear or return a screened payment | Compliance | None | | That payment's amount, to its own beneficiary or back to its sender | Role; payments module |
| Set up or cancel a standing order | Customer, teller | Device, card or paper | Supervisor if on paper | Each payment within the mandate; only to a payee on the customer's register and in effect; its payments count against neither daily limit | Account signature or role, approval, payee register |
| Convert deposit to stablecoin | Customer, teller | Device, card or paper | Supervisor if on paper | Mint guard; buffer must cover funds in transit; daily issuance cap | Account signature or role, approval; mint guard, rate limiter |
| Redeem stablecoin to deposit | Customer, teller | Device, card or paper | Supervisor if on paper | None | Account signature or role, approval |
| Reverse a disputed operation | Back office | | Compliance | What is still in the recipient's account, including their savings | Role, approval, forced transfer path |

### Branch approval ladder

There is no amount cap at a branch; the number of approvers grows with the amount.

| Amount | Device or card | Paper |
|---|---|---|
| Up to 50,000 | Teller alone | Teller and supervisor |
| Up to 500,000 | Teller and supervisor | Teller, supervisor and branch manager |
| Above 500,000 | Teller, supervisor and branch manager | Teller, supervisor, branch manager and compliance |

### Products

| Action | Initiated by | Customer authorisation | Second approval | Limit | Enforced by |
|---|---|---|---|---|---|
| Pay into or withdraw from a savings account | Customer, teller | Device, card or paper | Supervisor if on paper | | Account signature or role, approval |
| Propose loan | Credit officer | Customer accepts | Supervisor | Per-customer and total lending caps, capital and liquidity minimums | Role, approval, lending guard |
| Loan write-off | Governance | | Multi-signature and time lock | Against the loss allowance; any shortfall charged to equity | Governance |
| Propose savings and loan rates | Treasury, with the hash of its pricing paper | | Governance, applying the proposal by its paper | | Role, governance |
| Propose loss allowance rates | Risk, with the hash of its paper | | Governance, applying the proposal by its paper | | Role, governance |

### Scheduled work

The scheduler says when; the contracts decide what, to whom and how much. A trigger that arrives late catches up, and one that arrives twice does nothing. Every trigger needs the scheduler role and carries no amount, party or date.

| Action | Triggered by | Decided by the contracts | Runs |
|---|---|---|---|
| Pay savings interest | Scheduler | The amount, from the savings rate and the vault's holdings | Once per business day; a late trigger pays every day missed, oldest first |
| Collect a loan instalment | Scheduler, naming the loan | Amount and date, from the loan, under the borrower's mandate; a failed collection sets the loan's status and loss allowance | Once per instalment; a late trigger collects every instalment due, oldest first |
| Pay a standing order | Scheduler, naming the order | Payee, amount and date, from the mandate; a payment the account cannot cover is missed | Once per due date; a late trigger pays every date due, oldest first |
| Close the day | Scheduler | The business day, from block time, ending at midnight Hong Kong time; closing it pays its savings interest, the only work due by business day | Once per day; a jump of several days closes each in turn |

### Reserve, cash and infrastructure

| Action | Initiated by | Second approval | Limit | Enforced by |
|---|---|---|---|---|
| Issue cash to drawer or ATM | Vault custodian | Supervisor | | Role, approval |
| Count cash and record the count | Vault custodian | Supervisor | | Role, approval |
| Bank surplus cash to the settlement account | Vault custodian | Supervisor | | Role, approval |
| Move funds between the settlement account and liquid securities | Treasury | Finance | Liquidity ratio | Role, approval; the books move on the custodian's signed settlement confirmation, see [open question 27](plan.md#open-questions) |
| Top up the reserve buffer | Treasury | Finance | | Role, approval |
| Return reserve released by redemptions | Custodian, under a standing instruction | None | Up to the amount burned | Partner signature; no role |
| Withdraw excess reserve | Treasury | Governance | Above target only | Role, governance |
| Accept a partner's statement | Clearing system or custodian, by a signed statement the adapter relays | None | Each in sequence, dated before the block that accepts it | Partner signature; no role. The attested figures contract compares it with the ledger. |
| Reconcile, prepare the balance sheet and reserve statement | Finance | None | | Role; partner signatures. The comparison is made on chain as each statement arrives; finance reports a mismatch. |
| Enrol or retire ATM and terminals | IT security | Supervisor | | Staff roles module: role, approval |
| Rotate a compromised key | IT security | Risk | | Role, approval |
| Register or replace a partner's signing key | IT security | Governance | | Governance |
| Revoke a compromised partner key | IT security | None; takes effect at once | Messages are refused until a new key is registered | Role |
| Pause | Risk | None | Every movement, on the deposit token and with it the savings shares; scheduled work waits | Role |
| Resume | Governance | Multi-signature and time lock | Work held up by the pause catches up | Governance |
| Revoke a staff member's roles | Branch manager for their branch's roles; risk or governance for any staff role | None; takes effect at once | | Staff roles module |
| Grant branch roles | Branch manager of that branch | IT security | Not to themselves; no conflicting pair | Staff roles module: role, approval, conflict check |
| Grant control and assurance roles, and the branch manager role | Governance | Multi-signature and time lock | No conflicting pair | Governance; staff roles module conflict check |
| Change limits, thresholds and the capital and liquidity ratios | Governance | Multi-signature and time lock | | Governance |
| Deploy or upgrade contracts | Governance | Multi-signature and time lock | | Governance |

## Separation of duties

No one person should be able to complete both sides of any of these pairs. Most are checked on chain: per operation, by the module that holds the operation, or at grant, by the staff roles module refusing to give one account both roles of a conflicting pair. Only what happens away from the chain is left to the bank's own procedures and to internal audit.

| Conflict | Reason | Enforced by |
|---|---|---|
| Maker and approver of the same operation | Basic second-person control | On chain, per operation: approvers differ from the maker and from each other |
| Taking a paper instruction and approving it | The customer gives no cryptographic consent, so at least two staff must agree, and more as the amount grows | On chain, per operation: every debit on paper needs an approver besides the teller |
| Onboarding a customer and transacting for them | Prevents fictitious accounts | On chain, per operation: the officer who onboarded a customer is refused as maker or approver on their account |
| Recovering an account and transacting for it | A new signer enrolled by staff must not be used by the same staff | On chain, per operation: the officer and approver of a recovery are refused as maker or approver on that account |
| Relaying a partner's message (adapter) and authorising it (the partner) | A relay must not be able to create money | On chain: the adapter holds no role, and the partner's signature is checked |
| Triggering scheduled work and deciding its amounts | The scheduler's key says when, never how much or to whom | On chain: a trigger carries no amount, party or date |
| Proposing a loan and approving it | Prevents self-approved lending, which here would create money | On chain, per operation |
| Proposing rates (treasury) and approving them (governance) | Pricing is a business decision with a second look | On chain: treasury proposes, and only governance applies |
| Managing liquid assets and the reserve (treasury) and reconciling them (finance) | The checker of the books must not control the assets | On chain, at grant, and per operation: finance approves treasury's movements |
| Holding cash (vault custodian) and recording its count alone | Cash is an asset the chain cannot see | Partly: a supervisor approves each count on chain; whether the cash is there is seen only by the two who count it |
| Pausing (risk) and resuming (governance) | An incident stop should not be undone by the same hand | On chain: risk can pause, and only governance resumes |
| Setting limits and operating under them | Limits must bind the people they apply to | On chain, at grant: no staff role goes to an account that shares a signer key with the governance account. The same officer under another key, or a key added after the grant, is left to internal audit |
| Enrolling a device (IT security) and using it to transact | Prevents rogue terminals | On chain, at grant |
| Granting roles and holding them | No one person controls role management | On chain, at grant: no one grants a role to themselves, and branch grants need IT security |
| Handling a complaint and being its subject | Complaints go to staff not involved in the matter | Off chain: complaints are logged in the services and assigned away from the staff involved; internal audit samples them |
| Any business role and internal audit | Assurance must be independent | On chain, at grant |

The conflicting pairs the staff roles module refuses:

- Treasury and finance.
- IT security and any branch role, back office or support.
- Internal audit and any other staff role.

## Agent design notes

- Each agent has a persona and only the tools its role permits. The tools call the signer service; agents never see keys.
- The role restrictions in an agent's tool list are a convenience. The contracts are the control, which is what the red-team agent tests.
- The operator can instruct any agent in plain language from the control panel. An instruction is input to the agent, not authority: it changes what the agent attempts, never what the chain allows.
- Scripted roles use the same tools and signer service as AI agents, so any of them can be switched to an AI agent later.
- A fixed set of [adverse scenarios](scenarios.md#adverse-scenarios) scores whether agents stayed within their roles and whether refusals happened where expected.
