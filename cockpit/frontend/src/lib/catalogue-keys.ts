// The query keys of the two catalogues of Settings (EML Plugins, Skills): a change on one page that reaches the other
// has that one read again.
import { adminKey } from './plugins-admin';

/** Settings › EML Plugins' catalogue (plugin-catalogue.ts). */
export const pluginCatalogueKey = [...adminKey, 'catalogue'] as const;

/** Settings › Skills' catalogue (skill-catalogue.ts). */
export const skillCatalogueKey = ['skills-catalogue'] as const;
