/*
 * Investe — servidor de dados (Cloudflare Worker, plano grátis)
 *
 * O navegador não consegue ler Yahoo Finance, B3 e Tesouro direto (bloqueio CORS).
 * Este Worker busca esses dados no servidor e devolve para o app com CORS liberado.
 * Tudo fica em cache na borda da Cloudflare para gastar pouco do limite grátis (100 mil req/dia).
 *
 * Endpoints (todos GET):
 *   /chart?symbol=ITSA4.SA&range=1y&interval=1d[&events=div]   histórico (formato do Yahoo v8)
 *   /quote?symbols=ITSA4.SA,AAPL,BTC-BRL                        cotação de até 50 ativos
 *   /fundamentals?symbols=ITSA4.SA,PETR4.SA                     fundamentos + variações + DY (até 10)
 *   /dividends?tickers=ITSA4,KNCR11                             proventos oficiais da B3 (até 10)
 *   /tesouro[?date=AAAA-MM-DD]                                  preços e taxas oficiais do Tesouro Direto
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;
const TICKER_RE = /^[A-Z0-9]{4,7}$/;

function json(body, status = 200, ttlSeconds = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": ttlSeconds > 0 ? `public, max-age=${ttlSeconds}` : "no-store"
    }
  });
}

function listParam(params, name, max, re) {
  const raw = (params.get(name) || "").split(",").map((s) => s.trim()).filter(Boolean);
  const list = [...new Set(raw)].filter((s) => re.test(s));
  if (!list.length) throw httpError(400, `Informe ${name}`);
  if (list.length > max) throw httpError(400, `No máximo ${max} itens em ${name}`);
  return list;
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function fetchJSON(url, init = {}, timeoutMs = 9000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

/* ---------------- Yahoo Finance ---------------- */

// Cookie + crumb exigidos pelo quoteSummary/quote. Fica guardado enquanto a instância vive.
let yahooAuth = null;

async function getYahooAuth(force = false) {
  if (!force && yahooAuth && Date.now() - yahooAuth.at < 45 * 60 * 1000) return yahooAuth;
  const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
  const setCookies = typeof r1.headers.getSetCookie === "function" ? r1.headers.getSetCookie() : [r1.headers.get("set-cookie") || ""];
  const cookie = setCookies
    .flatMap((c) => c.split(/,(?=\s*[A-Za-z0-9_]+=)/))
    .map((c) => c.split(";")[0].trim())
    .filter((c) => c.includes("="))
    .join("; ");
  const r2 = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, Cookie: cookie },
    signal: AbortSignal.timeout(8000)
  });
  const crumb = (await r2.text()).trim();
  if (!r2.ok || !crumb || crumb.length > 40 || crumb.includes("<")) throw new Error("Yahoo crumb indisponível");
  yahooAuth = { cookie, crumb, at: Date.now() };
  return yahooAuth;
}

async function yahooAuthed(buildUrl) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const auth = await getYahooAuth(attempt > 0);
    try {
      return await fetchJSON(buildUrl(auth.crumb), { headers: { "User-Agent": UA, Cookie: auth.cookie } });
    } catch (e) {
      if (attempt === 0 && (e.status === 401 || e.status === 403)) continue;
      throw e;
    }
  }
  return null;
}

async function yahooChart(symbol, query) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;
  return fetchJSON(url, { headers: { "User-Agent": UA } });
}

const raw = (v) => {
  if (v && typeof v === "object") return typeof v.raw === "number" && Number.isFinite(v.raw) ? v.raw : null;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const round = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

async function routeChart(params) {
  const symbol = params.get("symbol") || "";
  if (!SYMBOL_RE.test(symbol)) throw httpError(400, "symbol inválido");
  const q = new URLSearchParams();
  for (const k of ["range", "interval", "period1", "period2", "events", "includePrePost"]) {
    const v = params.get(k);
    if (v && /^[A-Za-z0-9|]{1,20}$/.test(v)) q.set(k, v);
  }
  if (!q.has("interval")) q.set("interval", "1d");
  if (!q.has("range") && !q.has("period1")) q.set("range", "1mo");
  const data = await yahooChart(symbol, q.toString());
  const interval = q.get("interval");
  const intraday = /^\d+m$/.test(interval) || /^\d+h$/.test(interval);
  return { body: data, ttl: intraday ? 60 : q.has("period2") ? 6 * 3600 : 600 };
}

async function routeQuote(params) {
  const symbols = listParam(params, "symbols", 50, SYMBOL_RE);
  const data = await yahooAuthed(
    (crumb) =>
      `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}&crumb=${encodeURIComponent(crumb)}`
  );
  const results = (data?.quoteResponse?.result || []).map((r) => ({
    symbol: r.symbol,
    name: r.longName || r.shortName || r.symbol,
    currency: r.currency || null,
    price: raw(r.regularMarketPrice),
    changePct: round(raw(r.regularMarketChangePercent), 4),
    previousClose: raw(r.regularMarketPreviousClose),
    open: raw(r.regularMarketOpen),
    high: raw(r.regularMarketDayHigh),
    low: raw(r.regularMarketDayLow),
    marketCap: raw(r.marketCap),
    time: raw(r.regularMarketTime)
  }));
  return { body: { results }, ttl: 60 };
}

// Variações e proventos dos últimos 12 meses a partir do gráfico semanal de 2 anos
function returnsFromChart(chart, nowPrice) {
  const r = chart?.chart?.result?.[0];
  if (!r) return { returns: {}, div12m: null };
  const ts = r.timestamp || [];
  const closes = r.indicators?.quote?.[0]?.close || [];
  const bars = ts.map((t, i) => ({ t, c: closes[i] })).filter((b) => typeof b.c === "number" && b.c > 0);
  const now = Date.now() / 1000;
  const last = nowPrice > 0 ? nowPrice : bars.length ? bars[bars.length - 1].c : 0;
  const returns = {};
  const periods = { "1M": 30, "3M": 91, "6M": 182, "1A": 365 };
  for (const [k, days] of Object.entries(periods)) {
    const target = now - days * 86400;
    if (!bars.length || bars[0].t > target + 10 * 86400) continue;
    let ref = bars[0];
    for (const b of bars) {
      if (b.t <= target) ref = b;
      else break;
    }
    returns[k] = round((last / ref.c - 1) * 100, 2);
  }
  const divs = Object.values(r.events?.dividends || {});
  const div12m = divs.filter((d) => d.date >= now - 365 * 86400).reduce((a, d) => a + (Number(d.amount) || 0), 0);
  return { returns, div12m: divs.length ? round(div12m, 6) : 0 };
}

async function fundamentalsFor(symbol) {
  const modules = "price,assetProfile,summaryDetail,defaultKeyStatistics,financialData,incomeStatementHistory";
  const [summaryRes, chartRes] = await Promise.allSettled([
    yahooAuthed(
      (crumb) =>
        `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(crumb)}`
    ),
    yahooChart(symbol, "range=2y&interval=1wk&events=div")
  ]);
  const s = summaryRes.status === "fulfilled" ? summaryRes.value?.quoteSummary?.result?.[0] : null;
  const chart = chartRes.status === "fulfilled" ? chartRes.value : null;
  if (!s && !chart?.chart?.result?.[0]) return null;

  const p = s?.price || {};
  const sd = s?.summaryDetail || {};
  const ks = s?.defaultKeyStatistics || {};
  const fd = s?.financialData || {};
  const meta = chart?.chart?.result?.[0]?.meta || {};

  const price = raw(p.regularMarketPrice) ?? raw(meta.regularMarketPrice);
  const prev = raw(p.regularMarketPreviousClose) ?? raw(meta.chartPreviousClose);
  let changePct = raw(p.regularMarketChangePercent);
  changePct = changePct !== null ? changePct * 100 : price && prev ? (price / prev - 1) * 100 : null;

  // Lucro e receita anuais (até 4 balanços) para "nunca teve prejuízo" e crescimento
  const history = (s?.incomeStatementHistory?.incomeStatementHistory || [])
    .map((h) => ({ year: String(h.endDate?.fmt || "").slice(0, 4), netIncome: raw(h.netIncome), revenue: raw(h.totalRevenue) }))
    .filter((h) => h.year)
    .sort((a, b) => a.year.localeCompare(b.year));
  const cagr = (first, lastV, years) => (first > 0 && lastV > 0 && years > 0 ? (Math.pow(lastV / first, 1 / years) - 1) * 100 : null);
  const spanYears = history.length >= 2 ? Number(history[history.length - 1].year) - Number(history[0].year) : 0;
  const incomes = history.map((h) => h.netIncome).filter((v) => v !== null);
  const netProfit = raw(ks.netIncomeToCommon);

  const eps = raw(ks.trailingEps);
  const bvps = raw(ks.bookValue);
  let pl = raw(sd.trailingPE);
  if (pl === null && eps && price) pl = eps > 0 ? price / eps : null;
  let pvp = raw(ks.priceToBook);
  if (pvp === null && bvps > 0 && price) pvp = price / bvps;

  const { returns, div12m } = returnsFromChart(chart, price);

  return {
    symbol,
    name: p.longName || p.shortName || meta.longName || meta.shortName || symbol,
    currency: p.currency || meta.currency || null,
    financialCurrency: fd.financialCurrency || null,
    quoteType: p.quoteType || meta.instrumentType || null,
    sector: s?.assetProfile?.sector || null,
    industry: s?.assetProfile?.industry || null,
    price: round(price, 4),
    changePct: round(changePct, 4),
    marketCap: raw(p.marketCap) ?? raw(sd.marketCap),
    pl: round(pl, 2),
    pvp: round(pvp, 2),
    eps: round(eps, 4),
    bvps: round(bvps, 4),
    roe: round(raw(fd.returnOnEquity) !== null ? raw(fd.returnOnEquity) * 100 : null, 2),
    netMargin: round(raw(fd.profitMargins) !== null ? raw(fd.profitMargins) * 100 : null, 2),
    revenue: raw(fd.totalRevenue),
    netProfit,
    cash: raw(fd.totalCash),
    div12m,
    dy: price > 0 && div12m !== null ? round((div12m / price) * 100, 2) : null,
    neverLostMoney: incomes.length >= 3 ? incomes.every((v) => v > 0) && (netProfit === null || netProfit > 0) : null,
    profitGrowth: history.length >= 2 ? round(cagr(history[0].netIncome, history[history.length - 1].netIncome, spanYears), 2) : null,
    revGrowth: history.length >= 2 ? round(cagr(history[0].revenue, history[history.length - 1].revenue, spanYears), 2) : null,
    growthYears: spanYears || null,
    returns
  };
}

async function routeFundamentals(params) {
  const symbols = listParam(params, "symbols", 10, SYMBOL_RE);
  const out = {};
  const settled = await Promise.allSettled(symbols.map((s) => fundamentalsFor(s)));
  settled.forEach((r, i) => {
    out[symbols[i]] = r.status === "fulfilled" ? r.value : null;
  });
  return { body: { results: out, at: new Date().toISOString() }, ttl: 6 * 3600 };
}

/* ---------------- B3: proventos oficiais ---------------- */

const b64 = (obj) => btoa(JSON.stringify(obj));
const brDateToISO = (s) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const brNumber = (s) => {
  const n = parseFloat(String(s || "").replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

function normalizeB3Dividends(list, isinFilter) {
  const seen = new Set();
  const out = [];
  for (const d of list || []) {
    if (isinFilter && d.isinCode && !isinFilter(d.isinCode)) continue;
    const dataCom = brDateToISO(d.lastDatePrior);
    const dataPgto = brDateToISO(d.paymentDate);
    const amount = brNumber(d.rate);
    if (!dataCom || !amount) continue;
    const label = String(d.label || d.typeStock || "").trim().toUpperCase();
    const key = `${dataCom}|${dataPgto}|${amount}|${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dataCom, dataPgto, amount, label, isin: d.isinCode || null });
  }
  return out.sort((a, b) => a.dataCom.localeCompare(b.dataCom));
}

// Classe da ação pelo ISIN: BRITSAACNPR7 -> "PR" (PN), ...ACNOR -> "OR" (ON); units não têm "ACN"
function isinFilterFor(ticker) {
  const suffix = ticker.slice(4);
  const cls = { 3: "OR", 4: "PR", 5: "PA", 6: "PB", 7: "PC", 8: "PD" }[suffix];
  if (cls) return (isin) => isin.slice(6, 9) === "ACN" && isin.slice(9, 11) === cls;
  // Units/cotas: tira ações ON/PN e recibos de subscrição (ex.: BRKNCRR44M19)
  if (suffix === "11") return (isin) => isin.slice(6, 9) !== "ACN" && !/^R\d/.test(isin.slice(6, 8));
  return null;
}

// A B3 às vezes devolve o JSON "embrulhado" numa string: desembrulha
async function fetchB3(url) {
  let j = await fetchJSON(url, { headers: { "User-Agent": UA } });
  if (typeof j === "string") j = JSON.parse(j);
  return j;
}

async function b3Dividends(ticker) {
  const code = ticker.slice(0, 4);
  if (ticker.endsWith("11")) {
    // FIIs / fundos listados primeiro; se não for fundo, tenta como empresa (units como TAEE11)
    try {
      const url = `https://sistemaswebb3-listados.b3.com.br/fundsProxy/fundsCall/GetListedSupplementFunds/${b64({ cnpj: "0", identifierFund: code, typeFund: 7 })}`;
      const j = await fetchB3(url);
      const list = normalizeB3Dividends(j?.cashDividends, isinFilterFor(ticker));
      if (list.length) return { source: "B3 fundos", events: list };
    } catch (e) {
      // segue para empresa
    }
  }
  const url = `https://sistemaswebb3-listados.b3.com.br/listedCompaniesProxy/CompanyCall/GetListedSupplementCompany/${b64({ issuingCompany: code, language: "pt-br" })}`;
  const j = await fetchB3(url);
  const row = Array.isArray(j) ? j[0] : j;
  // Ticker sem lançamentos da sua classe devolve vazio (não mistura ON com PN)
  return { source: "B3 empresas", events: normalizeB3Dividends(row?.cashDividends || [], isinFilterFor(ticker)) };
}

async function routeDividends(params) {
  const tickers = listParam(params, "tickers", 10, TICKER_RE);
  const results = {};
  const settled = await Promise.allSettled(tickers.map((t) => b3Dividends(t)));
  settled.forEach((r, i) => {
    results[tickers[i]] = r.status === "fulfilled" ? r.value : null;
  });
  return { body: { results, at: new Date().toISOString() }, ttl: 6 * 3600 };
}

/* ---------------- Tesouro Direto (Tesouro Transparente) ---------------- */

const TESOURO_CSV =
  "https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/PrecoTaxaTesouroDireto.csv";

function latin1(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return s;
}

function parseTesouroLine(line) {
  const c = line.split(";");
  if (c.length < 8) return null;
  const vencimento = brDateToISO(c[1]);
  const dataBase = brDateToISO(c[2]);
  if (!vencimento || !dataBase) return null;
  return {
    tipo: c[0].trim(),
    vencimento,
    dataBase,
    taxaCompra: brNumber(c[3]),
    taxaVenda: brNumber(c[4]),
    puCompra: brNumber(c[5]),
    puVenda: brNumber(c[6]),
    puBase: brNumber(c[7])
  };
}

// O arquivo (~15 MB) vem com as datas mais recentes no começo: lê só o necessário e para.
async function readTesouroDates(targetDate, maxDates, maxBytes) {
  const res = await fetch(TESOURO_CSV, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok || !res.body) throw new Error(`Tesouro HTTP ${res.status}`);
  const reader = res.body.getReader();
  const byDate = new Map();
  let buffer = "";
  let bytes = 0;
  let header = true;
  let done = false;
  try {
    while (!done) {
      const { value, done: end } = await reader.read();
      if (end) break;
      bytes += value.length;
      buffer += latin1(value);
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (header) {
          header = false;
          continue;
        }
        const row = parseTesouroLine(line.trim());
        if (!row) continue;
        if (targetDate && row.dataBase > targetDate) continue;
        if (!byDate.has(row.dataBase)) {
          if (byDate.size >= maxDates) {
            done = true;
            break;
          }
          byDate.set(row.dataBase, []);
        }
        byDate.get(row.dataBase).push(row);
      }
      if (bytes > maxBytes) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return byDate;
}

async function routeTesouro(params) {
  const date = params.get("date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpError(400, "date inválida (AAAA-MM-DD)");
  // Sem data: dia mais recente + anterior (para a variação do dia). Com data: o pregão da data ou o anterior.
  const byDate = await readTesouroDates(date, date ? 1 : 2, date ? 6 * 1024 * 1024 : 512 * 1024);
  const dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) throw httpError(404, "Data fora do histórico lido");
  const latest = byDate.get(dates[0]);
  const prevMap = new Map((dates[1] ? byDate.get(dates[1]) : []).map((r) => [`${r.tipo}|${r.vencimento}`, r]));
  const titulos = latest
    .map((r) => {
      const prev = prevMap.get(`${r.tipo}|${r.vencimento}`);
      return {
        tipo: r.tipo,
        vencimento: r.vencimento,
        taxaCompra: r.taxaCompra,
        taxaVenda: r.taxaVenda,
        puCompra: r.puCompra,
        puVenda: r.puVenda,
        puBase: r.puBase,
        puVendaAnterior: prev ? prev.puVenda : null
      };
    })
    .sort((a, b) => a.tipo.localeCompare(b.tipo) || a.vencimento.localeCompare(b.vencimento));
  return {
    body: { dataBase: dates[0], dataAnterior: dates[1] || null, fonte: "Tesouro Transparente", titulos },
    ttl: date ? 7 * 24 * 3600 : 3 * 3600
  };
}

/* ---------------- Roteador ---------------- */

const ROUTES = {
  "/chart": routeChart,
  "/quote": routeQuote,
  "/fundamentals": routeFundamentals,
  "/dividends": routeDividends,
  "/tesouro": routeTesouro
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET") return json({ error: "Use GET" }, 405);

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return json({ ok: true, servico: "Investe dados", endpoints: Object.keys(ROUTES) });
    const handler = ROUTES[path];
    if (!handler) return json({ error: "Endpoint não encontrado" }, 404);

    // Cache da borda (não existe ao testar fora da Cloudflare)
    const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
    const cacheKey = new Request(url.toString(), { method: "GET" });
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    }

    try {
      const { body, ttl } = await handler(url.searchParams);
      const res = json(body, 200, ttl);
      if (cache && ttl > 0 && ctx?.waitUntil) ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      const status = e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403 ? e.status : 502;
      return json({ error: String(e.message || e) }, status);
    }
  }
};
