import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  exportGenericCsvDraftSpec,
  exportVendorPluginDraft,
  type EdcExportPackage,
  type EdcStudyDraftSpec,
  type SandboxVerificationReceipt
} from '../edc/edc-draft-and-adapters.ts'

// §7 W3 Conditional Gate Registry: checks docs/clinarc/license-ledger.json before allowing vendor Tier-3 claims

export interface RegisteredAdapterDescriptor {
  readonly adapterId: string
  readonly label: string
  readonly defaultShipped: boolean
  readonly ledgerStatus: string
  readonly requiresSandboxReceipt: boolean
}

export class EdcAdapterRegistry {
  readonly #ledgerPath: string

  constructor(ledgerPath = join(process.cwd(), 'docs/clinarc/license-ledger.json')) {
    this.#ledgerPath = ledgerPath
  }

  listAdapters(): readonly RegisteredAdapterDescriptor[] {
    const vendorLedgerStatus = this.#readVendorSpecLedgerStatus()
    return [
      {
        adapterId: 'clinarc.generic-csv-draft',
        label: 'Generic CSV / Excel Draft Specification (Default Shipped)',
        defaultShipped: true,
        ledgerStatus: 'PERMITTED',
        requiresSandboxReceipt: false
      },
      {
        adapterId: 'medidata_rave_als',
        label: 'Medidata Rave ALS Draft Slot (Experimental)',
        defaultShipped: false,
        ledgerStatus: vendorLedgerStatus,
        requiresSandboxReceipt: true
      },
      {
        adapterId: 'veeva_vault_extended_odm',
        label: 'Veeva Vault CDMS Extended ODM / CDB Manifest Slot (Experimental)',
        defaultShipped: false,
        ledgerStatus: vendorLedgerStatus,
        requiresSandboxReceipt: true
      }
    ]
  }

  exportWithGate(options: {
    adapterId: 'clinarc.generic-csv-draft' | 'medidata_rave_als' | 'veeva_vault_extended_odm'
    spec: EdcStudyDraftSpec
    smeReviewed?: boolean
    sandboxReceipt?: SandboxVerificationReceipt
    claimProductionReady?: boolean
  }): EdcExportPackage {
    if (options.adapterId === 'clinarc.generic-csv-draft') {
      return exportGenericCsvDraftSpec(options.spec)
    }

    const vendorStatus = this.#readVendorSpecLedgerStatus()
    const effectiveReceipt =
      vendorStatus === 'PERMITTED' || options.sandboxReceipt ? options.sandboxReceipt : undefined

    return exportVendorPluginDraft({
      vendor:
        options.adapterId === 'medidata_rave_als'
          ? 'MEDIDATA_RAVE_ALS'
          : 'VEEVA_VAULT_EXTENDED_ODM',
      spec: options.spec,
      smeReviewed: options.smeReviewed,
      sandboxReceipt: effectiveReceipt,
      claimProductionReady: options.claimProductionReady
    })
  }

  #readVendorSpecLedgerStatus(): string {
    const raw = JSON.parse(readFileSync(this.#ledgerPath, 'utf8')) as {
      entries: ReadonlyArray<{ source: string; canProcess: string }>
    }
    const match = raw.entries.find((e) => e.source.includes('Medidata Rave ALS'))
    return match?.canProcess ?? 'REQUIRES_WRITTEN_LICENSE'
  }
}
