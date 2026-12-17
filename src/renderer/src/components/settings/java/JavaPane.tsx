import { useEffect, useState } from 'react'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useJavaNavStatus } from '../../status-bar/java/use-java-nav-status'
import {
  DEFAULT_JAVA_NAV_MAX_MEMORY,
  isValidJavaNavMemory,
  parseJavaNavSettingsJson,
  type JavaNavSettings
} from '../../../../../shared/java-nav/java-nav-settings'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Textarea } from '../../ui/textarea'
import { DebouncedSettingsTextInput } from '../form-controls/DebouncedSettingsTextInput'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type JavaPaneProps = {
  settings: Pick<GlobalSettings, 'javaNav'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** A multi-line field that saves when it loses focus, so half-typed text never restarts the server. */
function BlurTextarea({
  value,
  commit,
  ...props
}: Omit<React.ComponentProps<typeof Textarea>, 'value' | 'onChange' | 'onBlur'> & {
  value: string
  commit: (next: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <Textarea
      {...props}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && commit(draft)}
    />
  )
}

export function JavaPane({ settings, updateSettings }: JavaPaneProps): React.JSX.Element {
  const t = useTranslate()
  const java = settings.javaNav ?? {}
  const update = (patch: Partial<JavaNavSettings>): void =>
    updateSettings({ javaNav: { ...java, ...patch } })

  // Pushed by main on every state change, so it stays current while servers start and sync.
  const status = useJavaNavStatus()

  const jsonError = (() => {
    const parsed = parseJavaNavSettingsJson(java.settingsJson)
    return 'error' in parsed ? parsed.error : null
  })()
  const memory = java.maxMemory?.trim() ?? ''

  const pathRow = (
    label: string,
    description: string,
    key: 'jdtlsHome' | 'javaHome' | 'lombokJar',
    placeholder: string
  ): React.JSX.Element => (
    <SettingsRow
      label={label}
      description={description}
      control={
        <DebouncedSettingsTextInput
          className="w-80 font-mono text-xs"
          value={java[key] ?? ''}
          placeholder={placeholder}
          spellCheck={false}
          commit={(next) => update({ [key]: next.trim() || undefined })}
        />
      }
    />
  )

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('components.settings.java.status.title', 'Language server')}
        action={
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void window.api.javaNav?.reimport()}
            >
              {t('components.settings.java.reimport', 'Resync projects')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void window.api.javaNav?.restart()}
            >
              {t('components.settings.java.restart', 'Restart')}
            </Button>
          </div>
        }
      >
        <SettingsSwitchRow
          label={t('components.settings.java.enabled.label', 'Use the Java language server')}
          description={t(
            'components.settings.java.enabled.description',
            'Go to definition and references resolve with Eclipse JDT LS (jdtls), as in VS Code. Off, or while it imports, Orca matches by name.'
          )}
          checked={java.languageServer !== false}
          onChange={(checked) => update({ languageServer: checked ? undefined : false })}
        />
        <div className="space-y-1 py-3 text-xs text-muted-foreground select-text">
          {status === null ? null : status.install ? (
            <>
              <p>
                jdtls: <span className="font-mono">{status.install.serverDir}</span>
              </p>
              <p>
                Java: <span className="font-mono">{status.install.java}</span> ·{' '}
                {status.install.maxMemory}
              </p>
              <p>
                Lombok:{' '}
                <span className="font-mono">
                  {status.install.lombokJar ?? t('components.settings.java.none', 'none')}
                </span>
              </p>
              <p>
                {t('components.settings.java.plugins', 'Plugins')}:{' '}
                <span className="font-mono">
                  {status.install.bundles.length
                    ? status.install.bundles.map((b) => b.split(/[\\/]/).pop()).join(', ')
                    : t('components.settings.java.none', 'none')}
                </span>
              </p>
              {status.sessions.map((session) => (
                <p key={session.root}>
                  <span className="font-mono">{session.root}</span>: {session.state}
                  {session.progress ? ` · ${session.progress}` : ''}
                  {session.error ? (
                    <span className="text-destructive"> · {session.error}</span>
                  ) : null}
                </p>
              ))}
              {status.notices.map((notice) => (
                <p key={notice.root}>
                  <span className="font-mono">{notice.root}</span>: {notice.message}
                </p>
              ))}
            </>
          ) : (
            <p className="text-destructive">
              {status.problem ??
                t(
                  'components.settings.java.notFound',
                  'jdtls was not found. Install it (brew install jdtls) or set its folder below, then Restart.'
                )}
            </p>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup title={t('components.settings.java.locations', 'Locations')}>
        {pathRow(
          t('components.settings.java.jdtlsHome.label', 'jdtls folder'),
          t(
            'components.settings.java.jdtlsHome.description',
            "The folder with plugins/ and config_*. Empty: Homebrew's, then the one in VS Code's Java extension."
          ),
          'jdtlsHome',
          '/opt/homebrew/opt/jdtls/libexec'
        )}
        {pathRow(
          t('components.settings.java.javaHome.label', 'Java home'),
          t(
            'components.settings.java.javaHome.description',
            'The JDK that runs jdtls: 21 or newer (recent jdtls needs 25). Your projects can build with any JDK. Empty: the newest found.'
          ),
          'javaHome',
          '/opt/homebrew/opt/openjdk'
        )}
        {pathRow(
          t('components.settings.java.lombok.label', 'Lombok jar'),
          t(
            'components.settings.java.lombok.description',
            'Makes Lombok-generated getters and builders resolve. Empty: the newest in ~/.m2.'
          ),
          'lombokJar',
          '~/.m2/repository/org/projectlombok/lombok/1.18.36/lombok-1.18.36.jar'
        )}
        <SettingsRow
          label={t('components.settings.java.memory.label', 'Maximum memory')}
          description={t(
            'components.settings.java.memory.description',
            'Heap of each server, like -Xmx. Large Bazel workspaces may need 4G or more.'
          )}
          note={
            memory && !isValidJavaNavMemory(memory) ? (
              <p className="text-xs text-destructive">
                {t('components.settings.java.memory.invalid', 'Use a size like 4G or 4096M.')}
              </p>
            ) : null
          }
          control={
            <DebouncedSettingsTextInput
              className="w-28 font-mono text-xs"
              value={java.maxMemory ?? ''}
              placeholder={DEFAULT_JAVA_NAV_MAX_MEMORY}
              spellCheck={false}
              commit={(next) => update({ maxMemory: next.trim() || undefined })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('components.settings.java.extensions.label', 'Extensions')}
        description={t(
          'components.settings.java.extensions.description',
          'jdtls plugins, such as Bazel support. For Bazel, list the directories to import in .eclipse/.bazelproject at the repository root; without it Orca does not start the server there.'
        )}
      >
        <SettingsSwitchRow
          label={t('components.settings.java.vscode.label', 'Load plugins from VS Code extensions')}
          description={t(
            'components.settings.java.vscode.description',
            'Installed VS Code (or Cursor, Windsurf...) extensions that contribute Java plugins, as VS Code loads them.'
          )}
          checked={java.vscodeExtensions !== false}
          onChange={(checked) => update({ vscodeExtensions: checked ? undefined : false })}
        />
        <SettingsRow
          alignTop
          label={t('components.settings.java.paths.label', 'More plugins')}
          description={t(
            'components.settings.java.paths.description',
            'One per line: a .jar, a folder of jars, or an unpacked VS Code extension folder (its contributes.javaExtensions).'
          )}
          control={
            <BlurTextarea
              className="h-24 w-80 font-mono text-xs"
              spellCheck={false}
              placeholder="~/Downloads/java-bazel-extension/extension"
              value={(java.extensionPaths ?? []).join('\n')}
              commit={(next) => {
                const paths = next
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean)
                update({ extensionPaths: paths.length ? paths : undefined })
              }}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('components.settings.java.bazelProject.label', 'Default Bazel project view')}
        description={t(
          'components.settings.java.bazelProject.description',
          "Written as .eclipse/.bazelproject into each Bazel worktree that has none, before its server starts. Code outside these directories still opens from Bazel's jars; find references only searches inside them."
        )}
      >
        <div className="py-3">
          <BlurTextarea
            className="h-40 w-full font-mono text-xs"
            spellCheck={false}
            placeholder={[
              'directories:',
              '  src/java/com/example/service',
              '  tests/java/com/example/service',
              '',
              'derive_targets_from_directories: true'
            ].join('\n')}
            value={java.defaultBazelProject ?? ''}
            commit={(next) => update({ defaultBazelProject: next.trim() ? next : undefined })}
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t('components.settings.java.serverSettings.label', 'Server settings (JSON)')}
        description={t(
          'components.settings.java.serverSettings.description',
          'Java settings as in VS Code\'s settings.json, applied over Orca\'s defaults. Example: {"java.import.exclusions": ["**/node_modules/**"], "java.bazel.log.level": "debug"}'
        )}
      >
        <div className="space-y-1 py-3">
          <BlurTextarea
            className="h-40 w-full font-mono text-xs"
            spellCheck={false}
            placeholder={'{\n  "java.import.exclusions": ["**/node_modules/**"]\n}'}
            value={java.settingsJson ?? ''}
            commit={(next) => update({ settingsJson: next.trim() ? next : undefined })}
          />
          {jsonError ? <p className="text-xs text-destructive">{jsonError}</p> : null}
        </div>
      </SettingsGroup>
    </div>
  )
}
