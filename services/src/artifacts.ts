// The compiled contracts, read from Hardhat's build output. Their ABIs are typed from the declarations
// Hardhat writes beside them, so a call with a wrong function name or argument fails the type check.

import { readFileSync } from 'node:fs'
import { decodeDeployData, type Abi, type Hex } from 'viem'
import type { AccessManager$Type } from '../../artifacts/@openzeppelin/contracts/access/manager/AccessManager.sol/artifacts.js'
import type { TimelockController$Type } from '../../artifacts/@openzeppelin/contracts/governance/TimelockController.sol/artifacts.js'
import type { ERC7913P256Verifier$Type } from '../../artifacts/@openzeppelin/contracts/utils/cryptography/verifiers/ERC7913P256Verifier.sol/artifacts.js'
import type { AccountRecovery$Type } from '../../artifacts/contracts/core/AccountRecovery.sol/artifacts.js'
import type { AssistedOperations$Type } from '../../artifacts/contracts/core/AssistedOperations.sol/artifacts.js'
import type { Attestations$Type } from '../../artifacts/contracts/core/Attestations.sol/artifacts.js'
import type { CashOperations$Type } from '../../artifacts/contracts/core/CashOperations.sol/artifacts.js'
import type { CustomerLimits$Type } from '../../artifacts/contracts/core/CustomerLimits.sol/artifacts.js'
import type { DepositToken$Type } from '../../artifacts/contracts/core/DepositToken.sol/artifacts.js'
import type { DisputeReversal$Type } from '../../artifacts/contracts/core/DisputeReversal.sol/artifacts.js'
import type { GeneralLedger$Type } from '../../artifacts/contracts/core/GeneralLedger.sol/artifacts.js'
import type { HoldRegister$Type } from '../../artifacts/contracts/core/HoldRegister.sol/artifacts.js'
import type { IncidentLog$Type } from '../../artifacts/contracts/core/IncidentLog.sol/artifacts.js'
import type { LendingGuard$Type } from '../../artifacts/contracts/core/LendingGuard.sol/artifacts.js'
import type { Loans$Type } from '../../artifacts/contracts/core/Loans.sol/artifacts.js'
import type { MultiSignerAccount$Type } from '../../artifacts/contracts/core/MultiSignerAccount.sol/artifacts.js'
import type { PartnerKeys$Type } from '../../artifacts/contracts/core/PartnerKeys.sol/artifacts.js'
import type { Payments$Type } from '../../artifacts/contracts/core/Payments.sol/artifacts.js'
import type { Rates$Type } from '../../artifacts/contracts/core/Rates.sol/artifacts.js'
import type { Savings$Type } from '../../artifacts/contracts/core/Savings.sol/artifacts.js'
import type { SecuritiesSales$Type } from '../../artifacts/contracts/core/SecuritiesSales.sol/artifacts.js'
import type { Stablecoin$Type } from '../../artifacts/contracts/core/Stablecoin.sol/artifacts.js'
import type { StablecoinReserve$Type } from '../../artifacts/contracts/core/StablecoinReserve.sol/artifacts.js'
import type { StandingOrders$Type } from '../../artifacts/contracts/core/StandingOrders.sol/artifacts.js'
import type { StaffRoles$Type } from '../../artifacts/contracts/core/StaffRoles.sol/artifacts.js'

interface Artifacts {
  AccessManager: AccessManager$Type
  TimelockController: TimelockController$Type
  ERC7913P256Verifier: ERC7913P256Verifier$Type
  AccountRecovery: AccountRecovery$Type
  AssistedOperations: AssistedOperations$Type
  Attestations: Attestations$Type
  CashOperations: CashOperations$Type
  CustomerLimits: CustomerLimits$Type
  DepositToken: DepositToken$Type
  DisputeReversal: DisputeReversal$Type
  GeneralLedger: GeneralLedger$Type
  HoldRegister: HoldRegister$Type
  IncidentLog: IncidentLog$Type
  LendingGuard: LendingGuard$Type
  Loans: Loans$Type
  MultiSignerAccount: MultiSignerAccount$Type
  PartnerKeys: PartnerKeys$Type
  Payments: Payments$Type
  Rates: Rates$Type
  Savings: Savings$Type
  SecuritiesSales: SecuritiesSales$Type
  Stablecoin: Stablecoin$Type
  StablecoinReserve: StablecoinReserve$Type
  StandingOrders: StandingOrders$Type
  StaffRoles: StaffRoles$Type
}

export type ContractName = keyof Artifacts
export type AbiOf<N extends ContractName> = Artifacts[N]['abi']

const sources: Record<ContractName, string> = {
  AccessManager: '@openzeppelin/contracts/access/manager/AccessManager.sol',
  TimelockController: '@openzeppelin/contracts/governance/TimelockController.sol',
  ERC7913P256Verifier: '@openzeppelin/contracts/utils/cryptography/verifiers/ERC7913P256Verifier.sol',
  AccountRecovery: 'contracts/core/AccountRecovery.sol',
  AssistedOperations: 'contracts/core/AssistedOperations.sol',
  Attestations: 'contracts/core/Attestations.sol',
  CashOperations: 'contracts/core/CashOperations.sol',
  CustomerLimits: 'contracts/core/CustomerLimits.sol',
  DepositToken: 'contracts/core/DepositToken.sol',
  DisputeReversal: 'contracts/core/DisputeReversal.sol',
  GeneralLedger: 'contracts/core/GeneralLedger.sol',
  HoldRegister: 'contracts/core/HoldRegister.sol',
  IncidentLog: 'contracts/core/IncidentLog.sol',
  LendingGuard: 'contracts/core/LendingGuard.sol',
  Loans: 'contracts/core/Loans.sol',
  MultiSignerAccount: 'contracts/core/MultiSignerAccount.sol',
  PartnerKeys: 'contracts/core/PartnerKeys.sol',
  Payments: 'contracts/core/Payments.sol',
  Rates: 'contracts/core/Rates.sol',
  Savings: 'contracts/core/Savings.sol',
  SecuritiesSales: 'contracts/core/SecuritiesSales.sol',
  Stablecoin: 'contracts/core/Stablecoin.sol',
  StablecoinReserve: 'contracts/core/StablecoinReserve.sol',
  StandingOrders: 'contracts/core/StandingOrders.sol',
  StaffRoles: 'contracts/core/StaffRoles.sol',
}

const root = new URL('../../artifacts/', import.meta.url)

export function abiOf<N extends ContractName>(name: N): Artifacts[N]['abi'] {
  return read(name).abi
}

export function bytecodeOf(name: ContractName): Hex {
  return read(name).bytecode as Hex
}

// The name a verifier knows the contract by: its source file and its name.
export function qualifiedName(name: ContractName): string {
  return `${sources[name]}:${name}`
}

// The constructor arguments a contract was deployed with, read back from its creation transaction's data,
// which is its deploy data as the bank deploys every contract directly, never from another contract.
export function constructorArgsOf(name: ContractName, data: Hex): readonly unknown[] {
  return decodeDeployData({ abi: abiOf(name) as Abi, bytecode: bytecodeOf(name), data }).args ?? []
}

const cache = new Map<ContractName, Artifacts[ContractName]>()

function read<N extends ContractName>(name: N): Artifacts[N] {
  let artifact = cache.get(name)
  if (!artifact) {
    artifact = JSON.parse(readFileSync(new URL(`${sources[name]}/${name}.json`, root), 'utf8')) as Artifacts[N]
    cache.set(name, artifact)
  }
  return artifact as Artifacts[N]
}

// Every ABI, so a refusal from any contract can be decoded by name.
export function allAbis(): Abi {
  return (Object.keys(sources) as ContractName[]).flatMap((name) => abiOf(name) as Abi)
}
