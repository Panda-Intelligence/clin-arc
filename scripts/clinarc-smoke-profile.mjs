// Shared setup for the packaged-app smoke runners.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Pre-seeds reviewer settings so a smoke run that is not about first-run setup skips that dialog. */
export async function seedReviewerProfile(profileDir, actorAlias = 'Smoke reviewer') {
  await writeFile(
    join(profileDir, 'clinarc-settings.json'),
    JSON.stringify({ actorAlias, defaultOutputDir: '', shareUsageCounters: false })
  )
}
