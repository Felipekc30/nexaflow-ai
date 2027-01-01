// Testes Playwright — Nexaflow AI
// Verifica as 5 rotas publicadas no Vercel.
// Base: microsoft/playwright (dept. 01 do carrossel).
//
// Como rodar (na pasta automacoes/):
//   npm install
//   npx playwright install chromium
//   npm test
// Para testar outro endereço: BASE_URL=https://outro-dominio npm test

// @ts-check
const { test, expect } = require('@playwright/test');

const BASE_URL = process.env.BASE_URL || 'https://seu-projeto.vercel.app';

test.describe('Nexaflow — rotas publicadas', () => {
  test('home retorna 200', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/`);
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body.toLowerCase()).toContain('nexaflow');
  });

  test('/cadastro.html retorna 200', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/cadastro.html`);
    expect(response.status()).toBe(200);
  });

  test('/login.html retorna 200', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/login.html`);
    expect(response.status()).toBe(200);
  });

  test('/app.html sem sessão redireciona para /login.html', async ({ page }) => {
    await page.goto(`${BASE_URL}/app.html`);
    await expect(page).toHaveURL(/\/login\.html/);
  });

  test('/cliente.html sem sessão redireciona para /login.html', async ({ page }) => {
    await page.goto(`${BASE_URL}/cliente.html`);
    await expect(page).toHaveURL(/\/login\.html/);
  });
});
