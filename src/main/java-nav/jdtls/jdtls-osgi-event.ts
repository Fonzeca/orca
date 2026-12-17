import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { javaNavLog } from './java-nav-log'
import { ls, type JdtlsInstall } from './jdtls-install'

const OSGI_EVENT_JAR = {
  name: 'org.osgi.service.event-1.4.1.jar',
  url: 'https://repo1.maven.org/maven2/org/osgi/org.osgi.service.event/1.4.1/org.osgi.service.event-1.4.1.jar',
  sha256: '9f11c68980dbd931850f3f27fc7c35e1d710ecc728fe872bd6d786cd7e4b7b5e'
}

/**
 * Plugins built on Equinox Event (Bazel's) need the OSGi Event API, which jdtls no longer ships:
 * fetched once from Maven Central into `dataDir`.
 * ponytail: recognized by bundle file name, not by reading each bundle's Import-Package.
 */
export async function withOsgiEventApi(
  install: JdtlsInstall,
  dataDir: string
): Promise<JdtlsInstall> {
  const names = [
    ...ls(join(install.serverDir, 'plugins')),
    ...install.bundles.map((b) => basename(b))
  ]
  if (
    !names.some((name) => name.startsWith('org.eclipse.equinox.event')) ||
    names.some((name) => name.startsWith('org.osgi.service.event'))
  ) {
    return install
  }
  const jar = join(dataDir, OSGI_EVENT_JAR.name)
  if (!existsSync(jar)) {
    try {
      const response = await fetch(OSGI_EVENT_JAR.url, { signal: AbortSignal.timeout(30_000) })
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      if (createHash('sha256').update(bytes).digest('hex') !== OSGI_EVENT_JAR.sha256) {
        throw new Error('checksum mismatch')
      }
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(jar, bytes)
    } catch (error) {
      javaNavLog(
        'error',
        `could not fetch ${OSGI_EVENT_JAR.url} (${String(error)}); plugins that need it will not load. Download it and add it in Settings → Java.`
      )
      return install
    }
  }
  return { ...install, bundles: [jar, ...install.bundles] }
}
