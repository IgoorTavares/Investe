# Servidor de dados do Investe (Cloudflare Worker — grátis)

O navegador não consegue ler direto o Yahoo Finance, a B3 e o Tesouro (bloqueio de segurança CORS),
e o plano grátis da brapi não dá proventos, fundamentos nem histórico maior que 3 meses.
Este pequeno servidor busca esses dados e entrega para o app. Plano grátis da Cloudflare:
100 mil consultas por dia (o app usa poucas centenas, porque tudo fica em cache).

Com ele ficam reais: **rankings** (P/L, P/VP, ROE, DY, margens, variações, Graham, Bazin),
**Tesouro Direto** (preço e taxa oficiais de todos os títulos), **proventos oficiais da B3**,
variação de 12 meses e gráficos longos.

## Passo a passo (uns 5 minutos)

1. Acesse https://dash.cloudflare.com/sign-up e crie a conta grátis (e-mail e senha). Confirme o e-mail.
2. No painel, menu da esquerda: **Compute (Workers)** → **Workers & Pages** → botão **Create** (Criar).
3. Escolha **Start with Hello World!** (ou "Create Worker").
4. Dê o nome **investe-dados** e clique em **Deploy**.
5. Clique em **Edit code** (Editar código).
6. Apague todo o código que aparece e cole o conteúdo inteiro do arquivo **worker.js** desta pasta.
7. Clique em **Deploy** (canto superior direito) e confirme.
8. Copie o endereço do seu Worker, algo como `https://investe-dados.SEU-USUARIO.workers.dev`.
   Para conferir, abra no navegador `https://investe-dados.SEU-USUARIO.workers.dev/tesouro` —
   deve aparecer uma lista de títulos do Tesouro.
9. No `app.js`, perto do começo, troque a linha:

   ```js
   const DATA_PROXY_URL = "";
   ```

   pelo seu endereço (sem barra no final):

   ```js
   const DATA_PROXY_URL = "https://investe-dados.SEU-USUARIO.workers.dev";
   ```

10. Publique o app como de costume (o `sw.js` já está com a versão nova do cache).

## Endpoints (para referência)

| Caminho | O que devolve | Cache |
|---|---|---|
| `/tesouro` | Títulos do Tesouro do último dia: taxas e PU de compra/resgate | 3 h |
| `/tesouro?date=2026-11-03` | Mesmo, na data pedida (usado no preço de compra) | 7 dias |
| `/dividends?tickers=ITSA4,KNCR11` | Proventos oficiais da B3 (até 10 ativos) | 6 h |
| `/fundamentals?symbols=ITSA4.SA,AAPL` | Fundamentos, DY 12M e variações (até 10 ativos) | 6 h |
| `/quote?symbols=ITSA4.SA,AAPL` | Cotações (até 50 ativos) | 1 min |
| `/chart?symbol=ITSA4.SA&range=1y&interval=1d` | Histórico (formato do Yahoo) | 10 min |

Fontes: Yahoo Finance, B3 (sistemaswebb3-listados) e Tesouro Transparente (dados abertos).
Se alguma fonte cair, o app volta sozinho para a brapi grátis e os valores de referência.
