import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  manifest: {
    name: 'Saleator',
    description: 'Cross-post listings bi-directionally between Vinted and LeBonCoin',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Saleator',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    permissions: ['sidePanel', 'storage', 'activeTab', 'tabs', 'scripting', 'clipboardWrite'],
    host_permissions: [
      '*://*.vinted.fr/*',
      '*://*.vinted.com/*',
      '*://*.vinted.es/*',
      '*://*.vinted.it/*',
      '*://*.vinted.de/*',
      '*://*.vinted.be/*',
      '*://*.vinted.nl/*',
      '*://*.vinted.pt/*',
      '*://*.vinted.lt/*',
      '*://*.vinted.pl/*',
      '*://*.vinted.cz/*',
      '*://*.vinted.se/*',
      '*://*.vinted.fi/*',
      '*://*.vinted.net/*',
      '*://*.leboncoin.fr/*',
      '*://*.leboncoin.net/*',
      '*://img.leboncoin.fr/*',
    ],
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
});
