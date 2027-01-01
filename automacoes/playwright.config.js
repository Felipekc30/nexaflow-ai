// Configuração do Playwright — Nexaflow AI
// @ts-check
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 30 * 1000,
  expect: {
    timeout: 10 * 1000,
  },
  // Só roda no Chromium para manter a instalação leve.
  // Para os outros navegadores: npx playwright install firefox webkit
  // e descomente projects abaixo.
  use: {
    baseURL: process.env.BASE_URL || 'https://seu-projeto.vercel.app',
    trace: 'on-first-retry',
  },
  reporter: [['list']],
});
