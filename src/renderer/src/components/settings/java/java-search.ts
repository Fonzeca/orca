import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getJavaPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('components.settings.java.search.title', 'Java language server'),
    description: translate(
      'components.settings.java.search.description',
      'jdtls, Java home, Lombok, Bazel and VS Code Java extensions.'
    ),
    keywords: ['java', 'jdtls', 'jdk', 'lombok', 'bazel', 'maven', 'gradle', 'vscode', 'definition']
  }
])
