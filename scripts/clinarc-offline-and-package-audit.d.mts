export function runClinArcOfflineAndPackageAudit(repoRoot?: string): Promise<{
  interceptedNetworkAttempts: string[]
  exportedArtifactCount: number
  verifiedRuleCount: number
}>
