import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  addDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { DEFAULT_FIREBASE_CONFIG } from "./firebase-config.js";

let auth = null;
let db = null;
let firebaseReady = false;

try {
  const app = initializeApp(DEFAULT_FIREBASE_CONFIG);
  auth = getAuth(app);
  db = getFirestore(app);
  firebaseReady = true;
  setPersistence(auth, browserLocalPersistence).catch(() => {});
} catch (err) {
  console.warn("Modo offline/localStorage ativo:", err);
}

const B3_STANDARD_FEE_RATE = 0.0003;

// Token opcional da brapi.dev (https://brapi.dev/dashboard). Sem token a brapi limita
// as consultas; nesse caso o app cai automaticamente no Yahoo Finance.
const BRAPI_TOKEN = "wx8N6Uu54QMsQsMgzXd52S";

// Tipos de ativo negociados na B3 (taxa B3 e sufixo .SA no Yahoo)
const B3_TYPES = ["Ações", "FIIs", "ETFs", "BDRs"];
// Tipos cotados em dólar (convertidos para R$ na consolidação)
const USD_TYPES = ["Stocks / Internacional"];
// Tipos que a brapi cota (B3 + ações americanas). O Yahoo (via proxy) fica só como reserva.
const BRAPI_TYPES = [...B3_TYPES, ...USD_TYPES];
const canUseBrapi = (type) => BRAPI_TYPES.includes(type);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Data local no formato AAAA-MM-DD (toISOString usa UTC e "pula" o dia depois das 21h no Brasil)
function localISODate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isUsdType(type) {
  return USD_TYPES.includes(type);
}

function brapiUrl(path, params = {}) {
  const qs = new URLSearchParams(params);
  if (BRAPI_TOKEN) qs.set("token", BRAPI_TOKEN);
  const query = qs.toString();
  return `https://brapi.dev/api${path}${query ? `?${query}` : ""}`;
}

// Símbolo equivalente no Yahoo Finance (null quando não existe, ex.: Tesouro Direto)
function yahooSymbolFor(ticker, type) {
  const t = (ticker || "").toUpperCase();
  if (!t) return null;
  if (type === "Tesouro Direto" || isTesouroTicker(t)) return null;
  if (type === "Criptomoedas") return `${t}-BRL`;
  if (isUsdType(type)) return t;
  return `${t}.SA`;
}

// Proxies CORS usados para ler o Yahoo Finance direto do navegador (tenta em ordem)
const CORS_PROXIES = [
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`
];

// A brapi recusa requisições simultâneas (erro 429): todas passam por esta fila, uma por vez.
// Sem token ela responde 401 para quase todos os ativos; nesse caso paramos de insistir na sessão.
let brapiQueue = Promise.resolve();
let brapiNeedsToken = false;

function brapiFetch(path, params = {}, timeoutMs = 8000) {
  const run = async () => {
    if (brapiNeedsToken && !BRAPI_TOKEN) return null;
    // 429 = "requisições simultâneas" (ex.: app aberto em duas abas): espera um pouco e tenta de novo
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchWithTimeout(brapiUrl(path, params), {}, timeoutMs);
        if (res.status === 429) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        if (res.status === 401 && !BRAPI_TOKEN) {
          brapiNeedsToken = true;
          console.info("brapi: crie um token grátis em https://brapi.dev/dashboard e coloque em BRAPI_TOKEN (app.js).");
          return null;
        }
        if (!res.ok) return null;
        return await res.json();
      } catch (e) {
        return null;
      }
    }
    return null;
  };
  const p = brapiQueue.then(run, run);
  brapiQueue = p.catch(() => null);
  return p;
}

/* SERVIDOR DE DADOS PRÓPRIO (Cloudflare Worker grátis — ver ATUALIZAÇÃO/cloudflare-worker/LEIA-ME.md)
   O navegador não consegue ler Yahoo Finance, B3 e Tesouro direto (bloqueio CORS) e o plano grátis
   da brapi só aceita 1 ativo por consulta, histórico de até 3 meses e não dá proventos/fundamentos.
   Com o endereço do Worker aqui, rankings, proventos, histórico longo e Tesouro passam a ser reais.
   Vazio = o app continua funcionando só com a brapi grátis e os valores de referência. */
const DATA_PROXY_URL = "https://investe-dados.tavaresigor904.workers.dev";
const dataProxyBase = (() => {
  let url = DATA_PROXY_URL;
  try {
    url = localStorage.getItem("investe_data_proxy") || url; // permite testar outro endereço sem editar o código
  } catch (e) {}
  return String(url || "").trim().replace(/\/+$/, "");
})();
const hasDataProxy = () => !!dataProxyBase;

async function proxyFetch(path, params = {}, timeoutMs = 15000) {
  if (!dataProxyBase) return null;
  try {
    const qs = new URLSearchParams(params).toString();
    const res = await fetchWithTimeout(`${dataProxyBase}${path}${qs ? `?${qs}` : ""}`, {}, timeoutMs);
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    console.warn("Servidor de dados indisponível:", path, e?.message || e);
    return null;
  }
}

// brapi grátis: só aceita estes períodos de histórico
const BRAPI_FREE_RANGES = ["1d", "5d", "1mo", "3mo"];

async function fetchYahooChart(symbol, query, timeoutMs = 8000) {
  if (hasDataProxy()) {
    const params = Object.fromEntries(new URLSearchParams(query));
    const json = await proxyFetch("/chart", { symbol, ...params }, timeoutMs + 4000);
    const result = json?.chart?.result?.[0];
    if (result) return result;
  }
  const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;
  for (const buildProxy of CORS_PROXIES) {
    try {
      const res = await fetchWithTimeout(buildProxy(yahooUrl), {}, timeoutMs);
      if (!res.ok) continue;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (result) return result;
    } catch (e) {
      // tenta o próximo proxy
    }
  }
  return null;
}

const CATEGORY_META = {
  "Ações": { label: "Ações", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>', order: 1 },
  "FIIs": { label: "FIIs", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"></rect><path d="M9 22v-4h6v4"></path><path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"></path></svg>', order: 2 },
  "Tesouro Direto": { label: "Tesouro Direto", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 22 7 12 2"></polygon><line x1="6" y1="7" x2="6" y2="18"></line><line x1="10" y1="7" x2="10" y2="18"></line><line x1="14" y1="7" x2="14" y2="18"></line><line x1="18" y1="7" x2="18" y2="18"></line><line x1="3" y1="21" x2="21" y2="21"></line></svg>', order: 3 },
  "ETFs": { label: "ETFs Nacionais", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>', order: 4 },
  "Stocks / Internacional": { label: "Stocks / Internacional", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>', order: 5 },
  "Criptomoedas": { label: "Criptomoedas", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"></polygon><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>', order: 6 },
  "BDRs": { label: "BDRs", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"></path><path d="M5 21V10l7-5 7 5v11"></path><path d="M9 21v-6h6v6"></path></svg>', order: 7 }
};

const ASSET_CATALOG = [
  {
    ticker: "ITUB4", name: "Itaú Unibanco PN", type: "Ações", sector: "Financeiro",
    price: 42.45, changePct: 0.55, marketCapB: 491.06, pl: 9.80, dy: 7.42, pvp: 2.04, roe: 21.40,
    netMargin: 11.97, revenueB: 325.4, netProfitB: 38.9, cashB: 142.0, profitGrowth5y: 14.2, revGrowth5y: 11.8,
    lpa: 4.33, vpa: 20.81, neverLostMoney: true, popularityRank: 3, color: "#ea580c", badge: "itaú",
    returns: { "1M": 2.15, "3M": 7.90, "1A": 28.40, "2A": 52.10, "5A": 96.30, "10A": 260.80 }
  },
  {
    ticker: "ABEV3", name: "Ambev ON", type: "Ações", sector: "Consumo não Cíclico",
    price: 16.11, changePct: 0.31, marketCapB: 249.45, pl: 15.84, dy: 5.25, pvp: 2.74, roe: 17.30,
    netMargin: 17.69, revenueB: 82.6, netProfitB: 14.6, cashB: 19.4, profitGrowth5y: 6.8, revGrowth5y: 9.4,
    lpa: 1.02, vpa: 5.88, neverLostMoney: true, popularityRank: 6, color: "#1e3a8a", badge: "ambev",
    returns: { "1M": 1.40, "3M": 4.20, "1A": 14.80, "2A": 21.50, "5A": 34.20, "10A": 68.00 }
  },
  {
    ticker: "BPAC11", name: "BTG Pactual Unit", type: "Ações", sector: "Financeiro",
    price: 60.65, changePct: 1.18, marketCapB: 247.55, pl: 12.45, dy: 2.34, pvp: 2.89, roe: 23.20,
    netMargin: 24.36, revenueB: 48.2, netProfitB: 11.7, cashB: 68.5, profitGrowth5y: 26.4, revGrowth5y: 22.1,
    lpa: 4.87, vpa: 20.99, neverLostMoney: true, popularityRank: 8, color: "#0284c7", badge: "btg",
    returns: { "1M": 3.80, "3M": 11.40, "1A": 38.90, "2A": 74.20, "5A": 195.00, "10A": 480.00 }
  },
  {
    ticker: "WEGE3", name: "WEG ON", type: "Ações", sector: "Bens Industriais",
    price: 49.98, changePct: 1.92, marketCapB: 209.78, pl: 33.46, dy: 4.01, pvp: 10.51, roe: 31.40,
    netMargin: 15.40, revenueB: 38.4, netProfitB: 5.9, cashB: 7.2, profitGrowth5y: 28.5, revGrowth5y: 21.6,
    lpa: 1.49, vpa: 4.76, neverLostMoney: true, popularityRank: 4, color: "#005ca9", badge: "weg",
    returns: { "1M": 4.20, "3M": 12.80, "1A": 41.50, "2A": 58.90, "5A": 165.40, "10A": 890.00 }
  },
  {
    ticker: "BBDC3", name: "Bradesco ON", type: "Ações", sector: "Financeiro",
    price: 14.50, changePct: 0.42, marketCapB: 170.46, pl: 6.21, dy: 10.12, pvp: 0.83, roe: 13.40,
    netMargin: 8.49, revenueB: 215.0, netProfitB: 18.2, cashB: 94.0, profitGrowth5y: 4.1, revGrowth5y: 7.2,
    lpa: 2.33, vpa: 17.47, neverLostMoney: true, popularityRank: 7, color: "#be123c", badge: "BBDC",
    returns: { "1M": 1.65, "3M": 5.80, "1A": 18.20, "2A": 26.40, "5A": 32.10, "10A": 115.00 }
  },
  {
    ticker: "ITSA4", name: "Itaúsa PN", type: "Ações", sector: "Financeiro",
    price: 14.09, changePct: 0.41, marketCapB: 158.23, pl: 8.36, dy: 7.95, pvp: 1.61, roe: 19.25,
    netMargin: 217.77, revenueB: 8.4, netProfitB: 18.3, cashB: 6.8, profitGrowth5y: 13.8, revGrowth5y: 10.5,
    lpa: 1.69, vpa: 8.75, neverLostMoney: true, popularityRank: 2, color: "#1e3a8a", badge: "ITAÚSA",
    returns: { "1M": 2.05, "3M": 6.95, "1A": 24.10, "2A": 48.20, "5A": 86.90, "10A": 268.00 }
  },
  {
    ticker: "VIVT3", name: "Telefônica Brasil ON", type: "Ações", sector: "Comunicações",
    price: 34.90, changePct: 0.28, marketCapB: 112.60, pl: 15.71, dy: 3.47, pvp: 1.69, roe: 10.76,
    netMargin: 11.40, revenueB: 54.8, netProfitB: 6.2, cashB: 5.4, profitGrowth5y: 8.9, revGrowth5y: 6.4,
    lpa: 2.22, vpa: 20.65, neverLostMoney: true, popularityRank: 11, color: "#6b21a8", badge: "vivo",
    returns: { "1M": 1.10, "3M": 4.90, "1A": 19.80, "2A": 36.40, "5A": 64.00, "10A": 148.00 }
  },
  {
    ticker: "SBSP3", name: "Sabesp ON", type: "Ações", sector: "Utilidade Pública",
    price: 29.63, changePct: 0.85, marketCapB: 104.72, pl: 14.41, dy: 4.88, pvp: 2.24, roe: 15.55,
    netMargin: 17.47, revenueB: 28.9, netProfitB: 5.05, cashB: 4.9, profitGrowth5y: 18.4, revGrowth5y: 11.2,
    lpa: 2.06, vpa: 13.23, neverLostMoney: true, popularityRank: 10, color: "#0284c7", badge: "sabesp",
    returns: { "1M": 2.90, "3M": 9.40, "1A": 36.20, "2A": 82.00, "5A": 154.00, "10A": 390.00 }
  },
  {
    ticker: "SANB11", name: "Santander Brasil Unit", type: "Ações", sector: "Financeiro",
    price: 27.66, changePct: 0.34, marketCapB: 103.68, pl: 7.88, dy: 7.85, pvp: 0.81, roe: 10.28,
    netMargin: 7.93, revenueB: 162.0, netProfitB: 12.8, cashB: 72.0, profitGrowth5y: 5.4, revGrowth5y: 8.1,
    lpa: 3.51, vpa: 34.15, neverLostMoney: true, popularityRank: 9, color: "#dc2626", badge: "SANB",
    returns: { "1M": 1.25, "3M": 3.70, "1A": 12.60, "2A": 19.80, "5A": 28.40, "10A": 135.00 }
  },
  {
    ticker: "PETR3", name: "Petrobras ON", type: "Ações", sector: "Petróleo, Gás e Biocombustíveis",
    price: 47.36, changePct: 1.45, marketCapB: 562.40, pl: 4.35, dy: 12.64, pvp: 1.21, roe: 27.82,
    netMargin: 21.40, revenueB: 498.0, netProfitB: 106.5, cashB: 64.2, profitGrowth5y: 31.2, revGrowth5y: 14.8,
    lpa: 10.89, vpa: 39.14, neverLostMoney: false, popularityRank: 1, color: "#008542", badge: "BR",
    returns: { "1M": -4.20, "3M": 3.84, "1A": 49.66, "2A": 67.03, "5A": 414.93, "10A": 907.85 }
  },
  {
    ticker: "PETR4", name: "Petrobras PN", type: "Ações", sector: "Petróleo, Gás e Biocombustíveis",
    price: 38.45, changePct: 1.12, marketCapB: 562.40, pl: 4.12, dy: 14.80, pvp: 1.15, roe: 27.82,
    netMargin: 21.40, revenueB: 498.0, netProfitB: 106.5, cashB: 64.2, profitGrowth5y: 31.2, revGrowth5y: 14.8,
    lpa: 9.33, vpa: 33.43, neverLostMoney: false, popularityRank: 1, color: "#008542", badge: "BR",
    returns: { "1M": -3.40, "3M": 4.20, "1A": 44.10, "2A": 55.80, "5A": 398.20, "10A": 860.40 }
  },
  {
    ticker: "VALE3", name: "Vale ON", type: "Ações", sector: "Materiais Básicos",
    price: 61.10, changePct: -1.15, marketCapB: 277.30, pl: 6.45, dy: 8.90, pvp: 1.28, roe: 19.80,
    netMargin: 20.15, revenueB: 212.4, netProfitB: 42.8, cashB: 31.5, profitGrowth5y: 16.5, revGrowth5y: 10.2,
    lpa: 9.47, vpa: 47.73, neverLostMoney: false, popularityRank: 4, color: "#0f766e", badge: "VALE",
    returns: { "1M": -3.40, "3M": -4.10, "1A": 5.20, "2A": 12.40, "5A": 84.60, "10A": 410.20 }
  },
  {
    ticker: "BBAS3", name: "Banco do Brasil ON", type: "Ações", sector: "Financeiro",
    price: 27.40, changePct: 0.37, marketCapB: 156.40, pl: 4.50, dy: 9.50, pvp: 0.86, roe: 19.20,
    netMargin: 13.80, revenueB: 248.0, netProfitB: 34.2, cashB: 112.0, profitGrowth5y: 19.4, revGrowth5y: 13.5,
    lpa: 6.09, vpa: 31.86, neverLostMoney: true, popularityRank: 2, color: "#ca8a04", badge: "BB",
    returns: { "1M": 1.10, "3M": 3.80, "1A": 16.90, "2A": 44.50, "5A": 112.00, "10A": 340.50 }
  },
  {
    ticker: "TAEE11", name: "Taesa Unit", type: "Ações", sector: "Utilidade Pública",
    price: 34.80, changePct: -0.42, marketCapB: 11.98, pl: 8.65, dy: 9.80, pvp: 1.72, roe: 19.90,
    netMargin: 41.20, revenueB: 3.4, netProfitB: 1.4, cashB: 1.6, profitGrowth5y: 11.2, revGrowth5y: 9.8,
    lpa: 4.02, vpa: 20.23, neverLostMoney: true, popularityRank: 5, color: "#1e3a8a", badge: "TAESA",
    returns: { "1M": -1.25, "3M": 2.40, "1A": 11.45, "2A": 18.90, "5A": 78.40, "10A": 245.10 }
  },
  {
    ticker: "TAEE4", name: "Taesa PN", type: "Ações", sector: "Utilidade Pública",
    price: 13.86, changePct: -0.35, marketCapB: 11.98, pl: 8.60, dy: 9.85, pvp: 1.70, roe: 19.90,
    netMargin: 41.20, revenueB: 3.4, netProfitB: 1.4, cashB: 1.6, profitGrowth5y: 11.2, revGrowth5y: 9.8,
    lpa: 1.61, vpa: 8.15, neverLostMoney: true, popularityRank: 8, color: "#1e3a8a", badge: "TAESA",
    returns: { "1M": -1.10, "3M": 2.15, "1A": 10.90, "2A": 17.60, "5A": 75.20, "10A": 238.00 }
  },
  {
    ticker: "CXSE3", name: "Caixa Seguridade ON", type: "Ações", sector: "Financeiro",
    price: 20.52, changePct: 0.84, marketCapB: 61.56, pl: 12.10, dy: 7.40, pvp: 3.45, roe: 28.50,
    netMargin: 64.50, revenueB: 7.9, netProfitB: 5.1, cashB: 3.4, profitGrowth5y: 22.0, revGrowth5y: 17.4,
    lpa: 1.70, vpa: 5.95, neverLostMoney: true, popularityRank: 6, color: "#005ca9", badge: "CAIXA",
    returns: { "1M": 3.12, "3M": 8.45, "1A": 32.80, "2A": 64.20, "5A": 142.00, "10A": 142.00 }
  },
  {
    ticker: "ISAE4", name: "ISA Energia Brasil PN", type: "Ações", sector: "Utilidade Pública",
    price: 24.60, changePct: 0.52, marketCapB: 16.20, pl: 7.95, dy: 8.40, pvp: 0.89, roe: 11.40,
    netMargin: 34.80, revenueB: 5.9, netProfitB: 2.05, cashB: 2.2, profitGrowth5y: 9.6, revGrowth5y: 8.4,
    lpa: 3.09, vpa: 27.64, neverLostMoney: true, popularityRank: 7, color: "#0284c7", badge: "isa",
    returns: { "1M": 1.45, "3M": 5.30, "1A": 15.80, "2A": 24.10, "5A": 68.50, "10A": 240.00 }
  },
  {
    ticker: "ISAE3", name: "ISA Energia Brasil ON", type: "Ações", sector: "Utilidade Pública",
    price: 26.10, changePct: 0.44, marketCapB: 16.20, pl: 8.40, dy: 7.95, pvp: 0.94, roe: 11.40,
    netMargin: 34.80, revenueB: 5.9, netProfitB: 2.05, cashB: 2.2, profitGrowth5y: 9.6, revGrowth5y: 8.4,
    lpa: 3.11, vpa: 27.77, neverLostMoney: true, popularityRank: 12, color: "#0284c7", badge: "isa",
    returns: { "1M": 1.30, "3M": 4.90, "1A": 14.90, "2A": 22.80, "5A": 65.00, "10A": 230.00 }
  },
  {
    ticker: "UGPA3", name: "Ultrapar ON", type: "Ações", sector: "Petróleo, Gás e Biocombustíveis",
    price: 21.90, changePct: -0.35, marketCapB: 24.40, pl: 9.40, dy: 6.90, pvp: 1.52, roe: 16.20,
    netMargin: 2.15, revenueB: 126.4, netProfitB: 2.7, cashB: 6.1, profitGrowth5y: 14.8, revGrowth5y: 9.1,
    lpa: 2.33, vpa: 14.41, neverLostMoney: false, popularityRank: 13, color: "#005ca9", badge: "ULTRA",
    returns: { "1M": -1.80, "3M": 4.10, "1A": 18.75, "2A": 42.30, "5A": 64.80, "10A": 95.40 }
  },
  {
    ticker: "ALOS3", name: "Allos ON", type: "Ações", sector: "Consumo Cíclico",
    price: 28.84, changePct: -0.68, marketCapB: 15.60, pl: 11.40, dy: 6.10, pvp: 0.92, roe: 8.10,
    netMargin: 28.40, revenueB: 2.8, netProfitB: 0.8, cashB: 1.9, profitGrowth5y: 12.1, revGrowth5y: 10.4,
    lpa: 2.53, vpa: 31.35, neverLostMoney: false, popularityRank: 14, color: "#0d9488", badge: "A",
    returns: { "1M": -2.30, "3M": 5.10, "1A": 19.40, "2A": 24.80, "5A": 52.30, "10A": 110.50 }
  },
  {
    ticker: "CAMB3", name: "Cambuci ON", type: "Ações", sector: "Consumo Cíclico",
    price: 11.45, changePct: 0.62, marketCapB: 0.48, pl: 7.80, dy: 6.45, pvp: 1.48, roe: 19.10,
    netMargin: 11.80, revenueB: 0.52, netProfitB: 0.06, cashB: 0.14, profitGrowth5y: 21.5, revGrowth5y: 14.2,
    lpa: 1.47, vpa: 7.74, neverLostMoney: false, popularityRank: 15, color: "#111827", badge: "C",
    returns: { "1M": 2.40, "3M": 6.80, "1A": 24.50, "2A": 58.20, "5A": 185.00, "10A": 420.00 }
  },
  {
    ticker: "BMGB4", name: "Banco BMG PN", type: "Ações", sector: "Financeiro",
    price: 4.18, changePct: 0.48, marketCapB: 2.44, pl: 6.10, dy: 9.85, pvp: 0.58, roe: 9.60,
    netMargin: 6.40, revenueB: 6.2, netProfitB: 0.4, cashB: 3.1, profitGrowth5y: 7.8, revGrowth5y: 8.9,
    lpa: 0.69, vpa: 7.21, neverLostMoney: false, popularityRank: 16, color: "#ea580c", badge: "BMG",
    returns: { "1M": 1.95, "3M": 8.20, "1A": 31.40, "2A": 48.60, "5A": 22.10, "10A": 22.10 }
  },
  {
    ticker: "ITSA3", name: "Itaúsa ON", type: "Ações", sector: "Financeiro",
    price: 11.15, changePct: 0.36, marketCapB: 158.23, pl: 7.65, dy: 7.85, pvp: 1.32, roe: 17.40,
    netMargin: 217.77, revenueB: 8.4, netProfitB: 18.3, cashB: 6.8, profitGrowth5y: 13.8, revGrowth5y: 10.5,
    lpa: 1.46, vpa: 8.45, neverLostMoney: true, popularityRank: 9, color: "#1e3a8a", badge: "ITAÚSA",
    returns: { "1M": 1.85, "3M": 6.40, "1A": 22.60, "2A": 45.80, "5A": 82.40, "10A": 255.00 }
  },
  {
    ticker: "ITUB3", name: "Itaú Unibanco ON", type: "Ações", sector: "Financeiro",
    price: 37.80, changePct: 0.49, marketCapB: 491.06, pl: 8.95, dy: 7.15, pvp: 1.68, roe: 21.40,
    netMargin: 11.97, revenueB: 325.4, netProfitB: 38.9, cashB: 142.0, profitGrowth5y: 14.2, revGrowth5y: 11.8,
    lpa: 4.22, vpa: 22.50, neverLostMoney: true, popularityRank: 7, color: "#ea580c", badge: "itaú",
    returns: { "1M": 1.90, "3M": 7.10, "1A": 26.40, "2A": 49.50, "5A": 91.20, "10A": 248.00 }
  },
  {
    ticker: "KNCR11", name: "Kinea Rendimentos Imobiliários", type: "FIIs", sector: "Papel (CRI)",
    price: 103.50, changePct: 0.24, marketCapB: 7.85, pl: null, dy: 11.40, pvp: 1.01, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 2, color: "#1d4ed8", badge: "KNCR",
    returns: { "1M": 0.95, "3M": 2.90, "1A": 12.40, "2A": 26.80, "5A": 68.50, "10A": 145.00 }
  },
  {
    ticker: "MXRF11", name: "Maxi Renda FII", type: "FIIs", sector: "Papel (CRI)",
    price: 8.96, changePct: -0.10, marketCapB: 3.92, pl: null, dy: 12.10, pvp: 0.96, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 1, color: "#4338ca", badge: "MXRF",
    returns: { "1M": 0.85, "3M": 2.40, "1A": 10.80, "2A": 23.40, "5A": 61.20, "10A": 132.00 }
  },
  {
    ticker: "HGLG11", name: "CSHG Logística", type: "FIIs", sector: "Logística",
    price: 158.90, changePct: 0.41, marketCapB: 5.38, pl: null, dy: 8.70, pvp: 0.98, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 3, color: "#0369a1", badge: "HGLG",
    returns: { "1M": 1.20, "3M": 3.50, "1A": 9.60, "2A": 18.20, "5A": 54.00, "10A": 168.00 }
  },
  {
    ticker: "XPML11", name: "XP Malls FII", type: "FIIs", sector: "Shoppings",
    price: 109.20, changePct: -0.35, marketCapB: 6.12, pl: null, dy: 9.30, pvp: 0.95, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 4, color: "#111827", badge: "XPML",
    returns: { "1M": 0.60, "3M": 2.10, "1A": 11.20, "2A": 24.50, "5A": 59.80, "10A": 120.00 }
  },
  {
    ticker: "IVVB11", name: "iShares S&P 500 FIC FI", type: "ETFs", sector: "Índice EUA",
    price: 358.40, changePct: 0.78, marketCapB: 14.20, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 1, color: "#181a20", badge: "IVVB",
    returns: { "1M": 2.80, "3M": 8.90, "1A": 34.20, "2A": 72.40, "5A": 148.60, "10A": 420.00 }
  },
  {
    ticker: "BOVA11", name: "iShares Ibovespa", type: "ETFs", sector: "Índice Brasil",
    price: 126.15, changePct: 0.48, marketCapB: 11.80, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: false, popularityRank: 2, color: "#15803d", badge: "BOVA",
    returns: { "1M": -0.65, "3M": 3.10, "1A": 12.80, "2A": 22.10, "5A": 38.40, "10A": 145.00 }
  },
  {
    ticker: "IPCA+2037", name: "Tesouro IPCA+ 2037", type: "Tesouro Direto", sector: "Títulos Públicos",
    price: 1520.00, changePct: 0.05, marketCapB: null, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 1, color: "#047857", badge: "TD",
    returns: { "1M": 1.28, "3M": 3.65, "1A": 13.40, "2A": 27.90, "5A": 74.20, "10A": 195.00 }
  },
  {
    ticker: "SELIC2029", name: "Tesouro Selic 2029", type: "Tesouro Direto", sector: "Títulos Públicos",
    price: 15420.00, changePct: 0.04, marketCapB: null, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 2, color: "#065f46", badge: "SELIC",
    returns: { "1M": 1.08, "3M": 3.25, "1A": 13.65, "2A": 28.40, "5A": 68.90, "10A": 162.00 }
  },
  {
    ticker: "AAPL", name: "Apple Inc.", type: "Stocks / Internacional", sector: "Tecnologia",
    price: 229.50, changePct: 0.65, marketCapB: 3480.0, pl: 34.8, dy: 0.45, pvp: 48.2, roe: 145.0,
    netMargin: 26.3, revenueB: 391.0, netProfitB: 102.8, cashB: 65.2, profitGrowth5y: 12.4, revGrowth5y: 8.6,
    lpa: 6.59, vpa: 4.76, neverLostMoney: true, popularityRank: 1, color: "#111827", badge: "AAPL",
    returns: { "1M": 1.90, "3M": 6.40, "1A": 24.80, "2A": 49.20, "5A": 115.00, "10A": 780.00 }
  },
  {
    ticker: "MSFT", name: "Microsoft Corp.", type: "Stocks / Internacional", sector: "Tecnologia",
    price: 425.10, changePct: 0.90, marketCapB: 3160.0, pl: 35.2, dy: 0.72, pvp: 11.8, roe: 35.6,
    netMargin: 35.9, revenueB: 245.1, netProfitB: 88.1, cashB: 75.5, profitGrowth5y: 16.8, revGrowth5y: 14.2,
    lpa: 12.08, vpa: 36.02, neverLostMoney: true, popularityRank: 2, color: "#0284c7", badge: "MSFT",
    returns: { "1M": 2.10, "3M": 5.80, "1A": 21.40, "2A": 54.00, "5A": 122.00, "10A": 690.00 }
  },
  {
    ticker: "NVDA", name: "NVIDIA Corp.", type: "Stocks / Internacional", sector: "Semicondutores",
    price: 138.80, changePct: 2.15, marketCapB: 3390.0, pl: 52.4, dy: 0.03, pvp: 45.1, roe: 115.0,
    netMargin: 55.0, revenueB: 96.3, netProfitB: 53.0, cashB: 34.8, profitGrowth5y: 68.0, revGrowth5y: 54.0,
    lpa: 2.65, vpa: 3.08, neverLostMoney: true, popularityRank: 3, color: "#16a34a", badge: "NVDA",
    returns: { "1M": 6.40, "3M": 18.20, "1A": 148.50, "2A": 410.00, "5A": 1950.00, "10A": 14200.00 }
  },
  {
    ticker: "O", name: "Realty Income Corp.", type: "Stocks / Internacional", sector: "REITs",
    price: 58.40, changePct: 0.35, marketCapB: 50.8, pl: 41.2, dy: 5.45, pvp: 1.38, roe: 4.9,
    netMargin: 18.2, revenueB: 4.9, netProfitB: 0.9, cashB: 0.4, profitGrowth5y: 6.2, revGrowth5y: 18.4,
    lpa: 1.42, vpa: 42.32, neverLostMoney: true, popularityRank: 4, color: "#0f766e", badge: "O",
    returns: { "1M": 1.15, "3M": 4.20, "1A": 11.80, "2A": 19.40, "5A": 28.00, "10A": 84.00 }
  },
  {
    ticker: "SGOV", name: "iShares 0-3 Month Treasury Bond ETF", type: "Stocks / Internacional", sector: "Renda Fixa EUA",
    price: 100.42, changePct: 0.02, marketCapB: 26.4, pl: null, dy: 4.85, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: true, popularityRank: 5, color: "#1e293b", badge: "SGOV",
    returns: { "1M": 0.41, "3M": 1.24, "1A": 5.12, "2A": 10.60, "5A": 21.40, "10A": 21.40 }
  },
  {
    ticker: "AAPL34", name: "Apple Inc. BDR", type: "BDRs", sector: "Tecnologia",
    price: 64.20, changePct: 0.72, marketCapB: 3480.0, pl: 34.8, dy: 0.45, pvp: 48.2, roe: 145.0,
    netMargin: 26.3, revenueB: 391.0, netProfitB: 102.8, cashB: 65.2, profitGrowth5y: 12.4, revGrowth5y: 8.6,
    lpa: 1.84, vpa: 1.33, neverLostMoney: true, popularityRank: 1, color: "#111827", badge: "AAPL",
    returns: { "1M": 2.10, "3M": 7.10, "1A": 28.50, "2A": 56.00, "5A": 135.00, "10A": 840.00 }
  },
  {
    ticker: "MSFT34", name: "Microsoft Corp. BDR", type: "BDRs", sector: "Tecnologia",
    price: 98.40, changePct: 0.88, marketCapB: 3160.0, pl: 35.2, dy: 0.72, pvp: 11.8, roe: 35.6,
    netMargin: 35.9, revenueB: 245.1, netProfitB: 88.1, cashB: 75.5, profitGrowth5y: 16.8, revGrowth5y: 14.2,
    lpa: 2.80, vpa: 8.34, neverLostMoney: true, popularityRank: 2, color: "#0284c7", badge: "MSFT",
    returns: { "1M": 2.30, "3M": 6.40, "1A": 24.90, "2A": 59.00, "5A": 138.00, "10A": 740.00 }
  },
  {
    ticker: "NVDC34", name: "NVIDIA Corp. BDR", type: "BDRs", sector: "Semicondutores",
    price: 16.20, changePct: 2.10, marketCapB: 3390.0, pl: 52.4, dy: 0.03, pvp: 45.1, roe: 115.0,
    netMargin: 55.0, revenueB: 96.3, netProfitB: 53.0, cashB: 34.8, profitGrowth5y: 68.0, revGrowth5y: 54.0,
    lpa: 0.31, vpa: 0.36, neverLostMoney: true, popularityRank: 3, color: "#16a34a", badge: "NVDA",
    returns: { "1M": 6.60, "3M": 19.10, "1A": 154.00, "2A": 425.00, "5A": 1990.00, "10A": 14500.00 }
  },
  {
    ticker: "BTC", name: "Bitcoin", type: "Criptomoedas", sector: "Layer 1",
    price: 512000.00, changePct: 1.85, marketCapB: 10120.0, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: false, popularityRank: 1, color: "#d97706", badge: "BTC",
    returns: { "1M": 8.40, "3M": 24.50, "1A": 112.00, "2A": 245.00, "5A": 480.00, "10A": 18500.00 }
  },
  {
    ticker: "ETH", name: "Ethereum", type: "Criptomoedas", sector: "Smart Contracts",
    price: 18400.00, changePct: 1.10, marketCapB: 2210.0, pl: null, dy: 0.0, pvp: null, roe: null,
    netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
    neverLostMoney: false, popularityRank: 2, color: "#4f46e5", badge: "ETH",
    returns: { "1M": 4.20, "3M": 14.10, "1A": 64.00, "2A": 128.00, "5A": 390.00, "10A": 6200.00 }
  }
];

const RECOMMENDED_PORTFOLIOS = [
  {
    title: "Carteira Dividendos Perenes (B3)",
    profile: "Foco em renda passiva previsível e empresas pagadoras recorrentes.",
    assets: ["TAEE11", "BBAS3", "ITSA4", "ISAE4", "CXSE3", "PETR3"]
  },
  {
    title: "Carteira FIIs Renda Mensal",
    profile: "Equilíbrio entre fundos de papel (CDI/IPCA) e tijolo (logística e shoppings).",
    assets: ["KNCR11", "MXRF11", "HGLG11", "XPML11"]
  },
  {
    title: "Carteira Patrimônio Global & Proteção",
    profile: "Exposição cambial em dólar, S&P 500 e títulos reais de longo prazo.",
    assets: ["IVVB11", "SGOV", "AAPL", "MSFT", "IPCA+2037"]
  }
];

/* AGENDA DE DIVIDENDOS */
const DIVIDEND_AGENDA_EVENTS = [
  { category: "Ações", ticker: "BBAS3", dataCom: "2026-10-15", dataPgto: "2026-10-30", kind: "JSCP", amount: 0.24, currency: "BRL" },
  { category: "Ações", ticker: "WEGE3", dataCom: "2026-10-21", dataPgto: "2026-11-12", kind: "Dividendos", amount: 0.14, currency: "BRL" },
  { category: "FIIs", ticker: "KNCR11", dataCom: "2026-10-30", dataPgto: "2026-11-13", kind: "Rendimentos", amount: 1.05, currency: "BRL" },
  { category: "FIIs", ticker: "MXRF11", dataCom: "2026-10-30", dataPgto: "2026-11-14", kind: "Rendimentos", amount: 0.09, currency: "BRL" },

  { category: "Ações", ticker: "CAMB3", dataCom: "2026-11-23", dataPgto: "2026-12-07", kind: "Dividendos", amount: 0.10, currency: "BRL" },
  { category: "Ações", ticker: "BMGB4", dataCom: "2026-11-23", dataPgto: "2026-12-04", kind: "JSCP", amount: 0.10, currency: "BRL" },
  { category: "Ações", ticker: "UGPA3", dataCom: "2026-11-23", dataPgto: "2026-12-03", kind: "Dividendos", amount: 1.00, currency: "BRL" },
  { category: "Ações", ticker: "ISAE4", dataCom: "2026-11-25", dataPgto: "2026-12-07", kind: "JSCP", amount: 0.19, currency: "BRL" },
  { category: "Ações", ticker: "ISAE3", dataCom: "2026-11-25", dataPgto: "2026-12-07", kind: "JSCP", amount: 0.19, currency: "BRL" },
  { category: "Ações", ticker: "ITSA3", dataCom: "2026-11-30", dataPgto: "2027-01-04", kind: "JSCP", amount: 0.02, currency: "BRL" },
  { category: "Ações", ticker: "ITSA4", dataCom: "2026-11-30", dataPgto: "2027-01-04", kind: "JSCP", amount: 0.02, currency: "BRL" },
  { category: "Ações", ticker: "ITUB3", dataCom: "2026-11-30", dataPgto: "2027-01-04", kind: "JSCP", amount: 0.02, currency: "BRL" },

  { category: "FIIs", ticker: "KNCR11", dataCom: "2026-11-30", dataPgto: "2026-12-11", kind: "Rendimentos", amount: 1.06, currency: "BRL" },
  { category: "FIIs", ticker: "MXRF11", dataCom: "2026-11-30", dataPgto: "2026-12-14", kind: "Rendimentos", amount: 0.09, currency: "BRL" },
  { category: "FIIs", ticker: "HGLG11", dataCom: "2026-11-30", dataPgto: "2026-12-14", kind: "Rendimentos", amount: 1.10, currency: "BRL" },
  { category: "FIIs", ticker: "XPML11", dataCom: "2026-11-30", dataPgto: "2026-12-15", kind: "Rendimentos", amount: 0.92, currency: "BRL" },

  { category: "Stocks", ticker: "AAPL", dataCom: "2026-11-09", dataPgto: "2026-11-12", kind: "Dividendos", amount: 0.25, currency: "USD" },
  { category: "Stocks", ticker: "MSFT", dataCom: "2026-11-19", dataPgto: "2026-12-10", kind: "Dividendos", amount: 0.83, currency: "USD" },
  { category: "BDRs", ticker: "AAPL34", dataCom: "2026-11-09", dataPgto: "2026-11-19", kind: "Dividendos", amount: 0.06, currency: "BRL" },
  { category: "REITs", ticker: "O", dataCom: "2026-11-30", dataPgto: "2026-12-15", kind: "Dividendos", amount: 0.26, currency: "USD" },
  { category: "ETFs Internacionais", ticker: "SGOV", dataCom: "2026-11-02", dataPgto: "2026-11-06", kind: "Dividendos", amount: 0.39, currency: "USD" },

  { category: "Ações", ticker: "TAEE11", dataCom: "2026-12-08", dataPgto: "2026-12-22", kind: "Dividendos", amount: 0.94, currency: "BRL" },
  { category: "Ações", ticker: "TAEE4", dataCom: "2026-12-08", dataPgto: "2026-12-22", kind: "Dividendos", amount: 0.31, currency: "BRL" },
  { category: "Ações", ticker: "CXSE3", dataCom: "2026-12-14", dataPgto: "2026-12-28", kind: "Dividendos", amount: 0.38, currency: "BRL" },
  { category: "Ações", ticker: "PETR3", dataCom: "2026-12-18", dataPgto: "2027-01-20", kind: "Dividendos", amount: 1.12, currency: "BRL" },
  { category: "Ações", ticker: "VALE3", dataCom: "2026-12-21", dataPgto: "2027-01-15", kind: "JSCP", amount: 1.45, currency: "BRL" },
  { category: "FIIs", ticker: "KNCR11", dataCom: "2026-12-30", dataPgto: "2027-01-14", kind: "Rendimentos", amount: 1.08, currency: "BRL" },
  { category: "FIIs", ticker: "MXRF11", dataCom: "2026-12-30", dataPgto: "2027-01-15", kind: "Rendimentos", amount: 0.10, currency: "BRL" },
  { category: "REITs", ticker: "O", dataCom: "2026-12-31", dataPgto: "2027-01-15", kind: "Dividendos", amount: 0.26, currency: "USD" },
  { category: "ETFs Internacionais", ticker: "SGOV", dataCom: "2026-12-01", dataPgto: "2026-12-07", kind: "Dividendos", amount: 0.40, currency: "USD" },

  { category: "Ações", ticker: "ITUB4", dataCom: "2027-01-04", dataPgto: "2027-02-01", kind: "JSCP", amount: 0.02, currency: "BRL" },
  { category: "Ações", ticker: "ALOS3", dataCom: "2027-01-12", dataPgto: "2027-01-26", kind: "Dividendos", amount: 0.28, currency: "BRL" },
  { category: "FIIs", ticker: "KNCR11", dataCom: "2027-01-29", dataPgto: "2027-02-12", kind: "Rendimentos", amount: 1.07, currency: "BRL" },
  { category: "FIIs", ticker: "HGLG11", dataCom: "2027-01-29", dataPgto: "2027-02-12", kind: "Rendimentos", amount: 1.10, currency: "BRL" }
];

const MONTHS_PT = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const DEFAULT_GOALS = {
  "Ações": 25,
  "FIIs": 25,
  "Tesouro Direto": 25,
  "ETFs": 25,
  "Stocks / Internacional": 0,
  "Criptomoedas": 0,
  "BDRs": 0
};

const state = {
  user: null,
  profile: {
    name: "Investidor",
    photo: "",
    phone: "",
    prefs: {
      keepLogged: true,
      biometry: false,
      notifDividends: true,
      notifNews: true,
      notifComments: false
    }
  },
  portfolios: [{ id: "rico", name: "RICO" }],
  activePortfolioId: "rico",
  transactions: [],
  allocationGoals: { ...DEFAULT_GOALS },
  favorites: [],
  liveQuotes: {},
  macro: {
    selic: 13.75,
    cdi: 13.65,
    ipca: 4.63
  },
  dollar: { price: 5.56, changePct: 0.32 },
  privacyHidden: false,
  operationType: "compra",
  selectedCategory: "Ações",
  categorySort: { field: "saldo", dir: "desc" },
  selectedTickerDetail: null,
  detailReturnView: "carteira",
  detailPeriod: "1A",
  detailQuoteMode: "ajustada",
  detailRealReturn: false,
  agendaCategory: "Ações",
  agendaDateType: "datacom",
  agendaYear: new Date().getFullYear(),
  agendaMonth: new Date().getMonth(),
  agendaSearchQuery: "",
  agendaReturnView: "home",
  newsSourceFilter: "TODAS",
  newsReturnView: "menu",
  newsItems: [],
  rankingClass: "acoes",
  rankingReturnView: "home",
  activeRankingKey: "nunca-prejuizo",
  rankingSectorFilter: "TODOS",
  rankingSearchQuery: "",
  rankingSort: { field: "marketCapB", dir: "desc" },
  rankingVisibleCols: ["marketCapB", "pl", "pvp", "dy", "price", "netMargin", "sector"],
  evoPeriod: "12m",
  evoTypeFilter: "TODOS",
  donutTypeFilter: "TODOS",
  donutSelectedIndex: 0,
  pmCalcMode: "tempo",
  pctCalcMode: "of",
  insightsReturnView: "menu",
  marketRegion: "BR",
  marketPeriod: "1D",
  selectedIndexKey: "IBOV",
  indexDetailPeriod: "1D",
  targetFilter: "TODOS",
  insightsPrefs: {
    weeklyReport: true,
    marketClose: true,
    assetVariation: true,
    dividends: true,
    assetNews: true,
    buyOrSell: true,
    indexAlerts: {
      IBOV: true,
      IFIX: true,
      IDIV: true,
      SMLL: true,
      IBRX100: true,
      SP500: true,
      NDX: true,
      DJI: true,
      RUT: true
    }
  },
  customTargetPrices: {},
  lastNotifiedState: {
    quotes: {},
    weeklyReportKey: "",
    marketCloseBRKey: "",
    marketCloseUSKey: "",
    dividendsPaidKeys: {},
    targetSignalKeys: {},
    indexAlertKeys: {}
  },
  charts: {}
};

const DEFAULT_PROFILE = JSON.parse(JSON.stringify(state.profile));

const fmtBRL = (val) =>
  Number(val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const fmtCurrency = (val, curr = "BRL") => {
  if (curr === "USD") {
    return `US$ ${Number(val || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return fmtBRL(val);
};

// Valor de provento por cota: até 4 casas quando pequeno (ex.: JCP de R$ 0,0242 não vira "R$ 0,02")
const fmtPerShare = (val, curr = "BRL") => {
  const num = Number(val || 0);
  const digits = Math.abs(num) < 1 ? 4 : 2;
  const txt = num.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: digits });
  return `${curr === "USD" ? "US$" : "R$"} ${txt}`;
};

const fmtCompactBRL = (val) => {
  const num = Number(val || 0);
  if (Math.abs(num) >= 1000) {
    return `R$ ${(num / 1000).toFixed(2).replace(".", ",")}K`;
  }
  return fmtBRL(num);
};

const fmtPct = (val) => {
  const num = Number(val || 0);
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2).replace(".", ",")}%`;
};

// Quantidade sem "lixo" de ponto flutuante (ex.: 0.30000000000000004 → 0,3)
const fmtQty = (val) => Number(val || 0).toLocaleString("pt-BR", { maximumFractionDigits: 8 });
// "1 cota" / "7 cotas" (antes saía "1 cotas")
const fmtCotas = (val) => `${fmtQty(val)} ${Number(val) === 1 ? "cota" : "cotas"}`;

// Formata o preço do ativo na moeda em que ele é cotado (US$ para stocks, R$ para o resto)
const fmtAssetPrice = (val, type) => (isUsdType(type) ? fmtCurrency(val, "USD") : fmtBRL(val));

const fmtPlainPct = (val) => `${Number(val || 0).toFixed(2).replace(".", ",")}%`;
const fmtRate = (val) => `${Number(val || 0).toFixed(2).replace(".", ",")}%`;

const fmtShortDateBR = (isoStr) => {
  if (!isoStr) return "--/--/--";
  const [y, m, d] = isoStr.split("-");
  return `${d}/${m}/${y.slice(-2)}`;
};

function parsePtNumber(str) {
  if (typeof str === "number") return str;
  if (!str) return 0;
  let clean = String(str).trim().replace(/[^\d.,-]/g, "");
  if (clean.includes(",") && clean.includes(".")) {
    clean = clean.replace(/\./g, "").replace(",", ".");
  } else if (clean.includes(",")) {
    clean = clean.replace(",", ".");
  }
  const num = parseFloat(clean);
  return Number.isNaN(num) ? 0 : num;
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return "Bom dia";
  if (h < 18) return "Boa tarde";
  return "Boa noite";
}

/* LISTA COMPLETA DA B3 (brapi grátis, ~2.300 ativos)
   Antes a busca e o "Adicionar ativo" só conheciam os ~40 ativos do catálogo (ex.: PSSA3 não aparecia).
   A lista é baixada uma vez e guardada por 7 dias; serve para buscar, sugerir e saber o tipo do ativo. */
const B3_LIST_CACHE_KEY = "investe_b3_list_v1";
const B3_LIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const b3List = { items: [], byTicker: new Map(), at: 0, loading: null };

function prettifyB3Name(raw) {
  const cleaned = String(raw || "")
    .replace(/\s*-?\s*RESPONSABILIDADE LIMITADA\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const keepUpper = new Set(["S.A.", "SA", "FII", "FI", "ETF", "BDR", "ON", "PN", "II", "III", "IV", "S&P", "IE"]);
  return cleaned
    .toLowerCase()
    .split(" ")
    .map((w) => (keepUpper.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

function b3TypeFor(row) {
  if (row.type === "bdr") return "BDRs";
  if (row.type === "fund") {
    const n = String(row.name || "").toUpperCase();
    if (/(ÍNDICE|INDICE|ETF|ISHARES)/.test(n) && !/IMOBILI/.test(n)) return "ETFs";
    return "FIIs"; // FIIs, Fiagro e FI-Infra
  }
  return "Ações";
}

function applyB3List(items) {
  b3List.items = items;
  b3List.byTicker = new Map(items.map((i) => [i.ticker, i]));
}

(function hydrateB3List() {
  try {
    const saved = JSON.parse(localStorage.getItem(B3_LIST_CACHE_KEY) || "null");
    if (saved && Array.isArray(saved.items) && saved.items.length) {
      applyB3List(saved.items);
      b3List.at = saved.at || 0;
    }
  } catch (e) {}
})();

function ensureB3TickerList() {
  if (b3List.items.length && Date.now() - b3List.at < B3_LIST_TTL_MS) return Promise.resolve(true);
  if (b3List.loading) return b3List.loading;
  b3List.loading = (async () => {
    const rows = [];
    for (let page = 1; page <= 3; page++) {
      const data = await brapiFetch("/quote/list", { limit: "2000", page: String(page) }, 20000);
      if (!Array.isArray(data?.stocks)) break;
      rows.push(...data.stocks);
      if (!data.hasNextPage) break;
    }
    // Sem o mercado fracionário (PSSA3F) — o ticker normal já cobre
    const items = rows
      .filter((r) => r && /^[A-Z0-9]{4,7}$/.test(r.stock || "") && !/F$/.test(r.stock))
      .map((r) => ({ ticker: r.stock, name: prettifyB3Name(r.name || r.stock), type: b3TypeFor(r) }));
    if (!items.length) return false;
    applyB3List(items);
    b3List.at = Date.now();
    safeLocalSet(B3_LIST_CACHE_KEY, JSON.stringify({ at: b3List.at, items }));
    return true;
  })().finally(() => {
    b3List.loading = null;
  });
  return b3List.loading;
}

// Catálogo + lista da B3, sem repetir, para busca e sugestões
function searchAssets(query, { type = null, limit = 50 } = {}) {
  const q = String(query || "").trim().toUpperCase();
  const seen = new Set();
  const out = [];
  const consider = (a) => {
    if (seen.has(a.ticker) || a.tesouroInactive) return;
    if (type && a.type !== type) return;
    if (q && !a.ticker.includes(q) && !String(a.name || "").toUpperCase().includes(q)) return;
    seen.add(a.ticker);
    out.push(a);
  };
  // Ticker exato primeiro, depois os que começam com o texto, depois o resto
  const all = [...ASSET_CATALOG, ...b3List.items];
  all.filter((a) => a.ticker === q).forEach(consider);
  all.filter((a) => a.ticker.startsWith(q)).forEach(consider);
  all.forEach(consider);
  return out.slice(0, limit);
}

function getAssetInfo(ticker) {
  const t = (ticker || "").toUpperCase();
  const found = ASSET_CATALOG.find((a) => a.ticker === t);
  if (found) return found;
  const listed = b3List.byTicker.get(t);
  if (listed) {
    return {
      ticker: t, name: listed.name, type: listed.type, sector: "—",
      price: null, changePct: 0, pl: null, dy: 0, pvp: null, roe: null,
      color: "#23262f", badge: t.replace(/\d+$/, "").slice(0, 4),
      returns: { "1M": null, "3M": null, "1A": null, "2A": null, "5A": null, "10A": null }
    };
  }
  // Ativo da lista ampliada dos rankings: tipo certo e dados reais, se já carregados
  let extraType = null;
  try {
    extraType = RANKING_EXTRA_TYPE[t] || null; // (declarado mais abaixo no arquivo)
  } catch (e) {}
  if (extraType) {
    const extra = buildRankingExtraAsset(t);
    const f = rankingData.byTicker[t]?.data;
    return {
      ticker: t, name: extra?.name || t, type: RANKING_EXTRA_TYPE[t], sector: extra?.sector || "—",
      price: null, changePct: 0, pl: f?.pl ?? null, dy: f?.dy ?? 0, pvp: f?.pvp ?? null, roe: f?.roe ?? null,
      color: "#23262f", badge: t.slice(0, 4),
      returns: { "1M": 0, "3M": 0, "1A": 0, "2A": 0, "5A": 0, "10A": 0 }
    };
  }
  return {
    ticker: t,
    name: t,
    type: "Ações",
    price: null, // sem cotação conhecida: usa a cotação ao vivo ou o preço médio pago
    changePct: 0,
    pl: null,
    dy: 0,
    pvp: null,
    roe: null,
    color: "#181a20",
    badge: t.slice(0, 4),
    returns: { "1M": 0, "3M": 0, "1A": 0, "2A": 0, "5A": 0, "10A": 0 }
  };
}

async function fetchMacroRates() {
  renderMacroRates();

  const fetchBcbSeries = async (seriesCode) => {
    const res = await fetchWithTimeout(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${seriesCode}/dados/ultimos/1?formato=json`);
    if (!res.ok) return null;
    const arr = await res.json();
    const rawVal = arr?.[0]?.valor;
    const parsed = parseFloat(rawVal);
    return !Number.isNaN(parsed) && parsed > 0 ? parsed : null;
  };

  try {
    const [selicVal, cdiVal, ipcaVal] = await Promise.all([
      fetchBcbSeries(432).catch(() => null),
      fetchBcbSeries(4389).catch(() => null),
      fetchBcbSeries(13522).catch(() => null)
    ]);

    if (selicVal !== null) {
      state.macro.selic = selicVal;
      if (cdiVal === null) state.macro.cdi = Number((selicVal - 0.10).toFixed(2));
    }
    if (cdiVal !== null) state.macro.cdi = cdiVal;
    if (ipcaVal !== null) state.macro.ipca = ipcaVal;

    renderMacroRates();
  } catch (e) {
    console.warn("Mantendo taxas macro vigentes:", e);
  }
}

function renderMacroRates() {
  const selicEl = document.getElementById("macro-selic");
  const cdiEl = document.getElementById("macro-cdi");
  const ipcaEl = document.getElementById("macro-ipca");

  if (selicEl) selicEl.textContent = fmtRate(state.macro.selic);
  if (cdiEl) cdiEl.textContent = fmtRate(state.macro.cdi);
  if (ipcaEl) ipcaEl.textContent = fmtRate(state.macro.ipca);
}

async function fetchHistoricalClosePrice(tickerRaw, dateStr, typeHint = null) {
  const ticker = (tickerRaw || "").trim().toUpperCase();
  if (!ticker || !dateStr) return null;

  if ((typeHint || getAssetInfo(ticker).type) === "Tesouro Direto" || isTesouroTicker(ticker)) {
    // Preço oficial de compra do Tesouro naquele dia (servidor de dados); sem servidor, o preço atual/referência
    const official = await fetchTesouroPriceOnDate(ticker, dateStr);
    if (official) return official;
    const found = ASSET_CATALOG.find((a) => a.ticker === ticker);
    return found ? { price: found.price, source: found.tesouro ? "Tesouro (hoje)" : "Referência" } : null;
  }

  const targetTs = Math.floor(new Date(`${dateStr}T23:59:59`).getTime() / 1000);
  const ageDays = (Date.now() / 1000 - targetTs) / 86400;
  // Escolhe o intervalo do histórico pela idade da data (antes era fixo em 3 meses)
  const range = ageDays <= 85 ? "3mo" : ageDays <= 175 ? "6mo" : ageDays <= 360 ? "1y" : ageDays <= 720 ? "2y" : ageDays <= 1800 ? "5y" : "max";

  // Último fechamento no dia ou antes dele. Se a data é anterior ao histórico, não chuta o preço atual.
  const pickCloseOnOrBefore = (bars) => {
    let chosen = null;
    for (const bar of bars) {
      if (bar.ts <= targetTs) chosen = bar;
      else break;
    }
    return chosen;
  };

  const assetType = typeHint || getAssetInfo(ticker).type;
  const isB3 = canUseBrapi(assetType); // B3 e ações americanas pela brapi

  // brapi grátis só tem 3 meses de histórico; datas mais antigas vão direto para o Yahoo (servidor de dados)
  if (isB3 && BRAPI_FREE_RANGES.includes(range)) {
    try {
      const data = await brapiFetch(`/quote/${encodeURIComponent(ticker)}`, { range, interval: "1d" });
      if (data) {
        const hist = data?.results?.[0]?.historicalDataPrice;
        if (Array.isArray(hist) && hist.length > 0) {
          const bars = hist
            .filter((item) => typeof item.close === "number" && item.close > 0)
            .map((item) => ({ ts: item.date, close: item.close }))
            .sort((a, b) => a.ts - b.ts);
          const chosen = pickCloseOnOrBefore(bars);
          if (chosen) return { price: Number(chosen.close.toFixed(2)), source: isUsdType(assetType) ? "Fechamento (EUA)" : "Fechamento B3" };
        }
      }
    } catch (e) {
      console.warn("brapi indisponível para histórico, tentando Yahoo:", e);
    }
  }

  try {
    const symbol = yahooSymbolFor(ticker, assetType);
    if (symbol) {
      const period1 = targetTs - 86400 * 10;
      const period2 = targetTs + 86400;
      const result = await fetchYahooChart(symbol, `period1=${period1}&period2=${period2}&interval=1d`);
      const timestamps = result?.timestamp || [];
      const closes = result?.indicators?.quote?.[0]?.close || [];
      const bars = timestamps
        .map((ts, i) => ({ ts, close: closes[i] }))
        .filter((b) => typeof b.close === "number" && b.close > 0)
        .sort((a, b) => a.ts - b.ts);
      const chosen = pickCloseOnOrBefore(bars) || bars[bars.length - 1];
      if (chosen) return { price: Number(chosen.close.toFixed(2)), source: isB3 ? "Fechamento B3" : "Fechamento" };
    }
  } catch (e) {
    console.warn("Fallback para catálogo local:", e);
  }

  const catalogMatch = ASSET_CATALOG.find((a) => a.ticker === ticker);
  if (catalogMatch) {
    return { price: catalogMatch.price, source: "Fechamento ref." };
  }
  return null;
}

function recalculateModalTotals(autoUpdateB3Fee = true) {
  const qty = parseFloat(document.getElementById("asset-qty").value) || 0;
  const price = parseFloat(document.getElementById("asset-price").value) || 0;
  const costsInput = document.getElementById("asset-costs");
  const assetType = document.getElementById("asset-type").value;

  const gross = qty * price;

  if (autoUpdateB3Fee) {
    const isB3Exchange = B3_TYPES.includes(assetType);
    const fee = isB3Exchange && gross > 0 ? Number((gross * B3_STANDARD_FEE_RATE).toFixed(2)) : 0;
    costsInput.value = fee.toFixed(2);
  }

  const costs = parseFloat(costsInput.value) || 0;
  const total = state.operationType === "compra" ? gross + costs : Math.max(0, gross - costs);
  document.getElementById("modal-total-value").textContent = isUsdType(assetType)
    ? `${fmtCurrency(total, "USD")} (≈ ${fmtBRL(total * state.dollar.price)})`
    : fmtBRL(total);
}

// Ajusta textos do formulário conforme a moeda do tipo de ativo
function syncAssetModalCurrencyLabels() {
  const assetType = document.getElementById("asset-type")?.value;
  const priceLabel = document.querySelector('label[for="asset-price"]');
  if (priceLabel) priceLabel.textContent = isUsdType(assetType) ? "Preço em US$" : "Preço em R$";
  const dateLabel = document.querySelector('label[for="asset-date"]');
  if (dateLabel) dateLabel.textContent = state.operationType === "venda" ? "Data da venda" : "Data de compra";
  const submitBtn = document.querySelector('#add-asset-form button[type="submit"]');
  if (submitBtn) submitBtn.textContent = state.operationType === "venda" ? "Registrar venda" : "+ Adicionar ativo";
}

let historicalPriceRequestSeq = 0;

async function handleTickerOrDateChange() {
  const ticker = document.getElementById("asset-ticker").value.trim().toUpperCase();
  const dateStr = document.getElementById("asset-date").value;
  const assetType = document.getElementById("asset-type").value;
  const badge = document.getElementById("historical-price-badge");

  if (!ticker || ticker.length < 2 || !dateStr) return;

  const requestId = ++historicalPriceRequestSeq;
  badge.textContent = "Buscando...";
  badge.classList.remove("hidden");

  const result = await fetchHistoricalClosePrice(ticker, dateStr, assetType);
  // Ignora respostas atrasadas de buscas anteriores (ticker/data mudaram nesse meio tempo)
  if (requestId !== historicalPriceRequestSeq) return;
  if (result && result.price > 0) {
    document.getElementById("asset-price").value = result.price.toFixed(2);
    badge.textContent = result.source;
    recalculateModalTotals(true);
  } else {
    badge.classList.add("hidden");
  }
}

// Momento de criação de um lançamento (desempate quando duas ordens têm a mesma data)
function getTxCreatedMs(tx) {
  if (Number(tx.createdAtMs) > 0) return Number(tx.createdAtMs);
  if (typeof tx.createdAt?.toMillis === "function") return tx.createdAt.toMillis();
  if (tx.createdAt?.seconds) return tx.createdAt.seconds * 1000;
  if (typeof tx.createdAt === "number") return tx.createdAt;
  const fromId = /^tx_(\d+)$/.exec(tx.id || "");
  return fromId ? Number(fromId[1]) : 0;
}

// Ordem cronológica: o preço médio depende da ordem compra → venda.
// O Firestore devolve os documentos em ordem de ID (aleatória), por isso é obrigatório ordenar.
function getSortedTransactions(direction = "asc") {
  const mult = direction === "asc" ? 1 : -1;
  return [...state.transactions].sort((a, b) => {
    const byDate = (a.date || "").localeCompare(b.date || "");
    if (byDate !== 0) return byDate * mult;
    return (getTxCreatedMs(a) - getTxCreatedMs(b)) * mult;
  });
}

// Câmbio usado no custo: o registrado na ordem (novas ordens) ou o dólar atual (ordens antigas)
function getTxFxRate(tx) {
  if (!isUsdType(tx.type || getAssetInfo(tx.ticker).type)) return 1;
  const fx = Number(tx.fxRate);
  return fx > 0 ? fx : state.dollar.price;
}

// Livro de posições por ativo, em ordem cronológica. Além do custo da posição aberta, guarda
// o lucro/prejuízo realizado nas vendas (antes sumia ao vender), o total já aplicado
// e a data de compra do lote aberto mais antigo (base de todos os cálculos "desde a compra").
function buildPositionLedger(untilDate = null) {
  const map = {};
  for (const tx of getSortedTransactions("asc")) {
    if (!tx.ticker) continue;
    if (untilDate && (tx.date || "") > untilDate) continue;
    const t = String(tx.ticker).toUpperCase();
    if (!map[t]) {
      map[t] = {
        ticker: t,
        type: tx.type || getAssetInfo(t).type,
        qty: 0,
        totalCost: 0,
        totalCostNative: 0,
        realizedGain: 0,
        totalBoughtCost: 0,
        firstBuyDate: null,
        openSince: null
      };
    }
    const pos = map[t];
    const q = Number(tx.qty) || 0;
    const p = Number(tx.price) || 0;
    const c = Number(tx.costs) || 0;
    const fx = getTxFxRate(tx);

    if (tx.op === "venda") {
      if (pos.qty > 0 && q > 0) {
        const soldQty = Math.min(q, pos.qty);
        const ratio = soldQty / pos.qty;
        const costOut = pos.totalCost * ratio;
        const proceeds = (soldQty * p - c * (soldQty / q)) * fx;
        pos.realizedGain += proceeds - costOut;
        pos.totalCost = Math.max(0, pos.totalCost - costOut);
        pos.totalCostNative = Math.max(0, pos.totalCostNative * (1 - ratio));
        pos.qty = Math.max(0, pos.qty - soldQty);
        if (pos.qty <= 0.00001) pos.openSince = null;
      }
    } else {
      if (pos.qty <= 0.00001) pos.openSince = tx.date || null;
      if (!pos.firstBuyDate) pos.firstBuyDate = tx.date || null;
      pos.qty += q;
      pos.totalCost += (q * p + c) * fx;
      pos.totalCostNative += q * p + c;
      pos.totalBoughtCost += (q * p + c) * fx;
    }
  }
  return map;
}

function getConsolidatedPositions(untilDate = null) {
  return Object.values(buildPositionLedger(untilDate)).filter((pos) => pos.qty > 0.00001);
}

// Resultado das vendas + total aplicado + data da primeira compra da carteira
function getPortfolioHistorySummary() {
  let realizedGain = 0;
  let totalBoughtCost = 0;
  let firstBuyDate = null;
  for (const pos of Object.values(buildPositionLedger())) {
    realizedGain += pos.realizedGain;
    totalBoughtCost += pos.totalBoughtCost;
    if (pos.firstBuyDate && (!firstBuyDate || pos.firstBuyDate < firstBuyDate)) firstBuyDate = pos.firstBuyDate;
  }
  return { realizedGain, totalBoughtCost, firstBuyDate };
}

// CDI / IPCA acumulados no mesmo período em que o dinheiro ficou aplicado:
// cada compra rende o índice proporcional aos dias desde a sua data, ponderado pelo valor.
function getBenchmarkSincePurchases(annualRatePct) {
  const rate = Number(annualRatePct) || 0;
  const todayMs = new Date(`${localISODate()}T00:00:00`).getTime();
  let weighted = 0;
  let weights = 0;
  for (const tx of state.transactions) {
    if (tx.op === "venda" || !tx.date) continue;
    const amount = ((Number(tx.qty) || 0) * (Number(tx.price) || 0) + (Number(tx.costs) || 0)) * getTxFxRate(tx);
    if (amount <= 0) continue;
    const days = Math.max(0, (todayMs - new Date(`${tx.date}T00:00:00`).getTime()) / 86400000);
    weighted += amount * (Math.pow(1 + rate / 100, days / 365) - 1) * 100;
    weights += amount;
  }
  return weights > 0 ? weighted / weights : 0;
}

function getHeldQty(ticker, untilDate = null) {
  const t = String(ticker || "").toUpperCase();
  return getConsolidatedPositions(untilDate).find((p) => p.ticker === t)?.qty || 0;
}

// Cotação atual do ativo: ao vivo > catálogo > preço médio pago
function getCurrentQuote(ticker, fallbackPrice = 0) {
  const t = String(ticker || "").toUpperCase();
  const live = state.liveQuotes[t];
  if (live && live.price > 0) return live;
  const info = getAssetInfo(t);
  return {
    price: info.price > 0 ? info.price : fallbackPrice,
    changePct: info.changePct || 0
  };
}

// Proventos já pagos (data de pagamento até hoje) considerando a quantidade que você tinha na Data Com
/* PROVENTOS REAIS (brapi) — a agenda embutida tinha datas/valores errados e eventos inexistentes.
   Agora os ativos da B3 usam os proventos oficiais da brapi; a lista embutida fica só como reserva
   (sem internet / sem token) e para Stocks, REITs e ETFs internacionais. */
const REAL_DIVIDENDS_CACHE_KEY = "investe_dividends_cache_v2"; // v2: fonte oficial B3 (via servidor de dados)
const REAL_DIVIDENDS_TTL_MS = 12 * 60 * 60 * 1000;
const realDividends = { byTicker: {}, failedAt: {}, version: 0, loading: false };
let dividendEventsMemo = { version: -1, list: [] };

(function hydrateRealDividendsCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(REAL_DIVIDENDS_CACHE_KEY) || "null");
    if (saved && saved.byTicker && Date.now() - saved.at < REAL_DIVIDENDS_TTL_MS) {
      realDividends.byTicker = saved.byTicker;
      realDividends.version++;
    }
  } catch (e) {
    // cache corrompido: ignora
  }
})();

const DIVIDEND_KIND_LABELS = { RENDIMENTO: "Rendimentos", DIVIDENDO: "Dividendos", JCP: "JSCP", "JRS CAP PROPRIO": "JSCP", AMORTIZACAO: "Amortização", "AMORTIZAÇÃO": "Amortização" };

function normalizeBrapiDividends(ticker, cashDividends) {
  const type = getAssetInfo(ticker).type;
  const category = type === "BDRs" ? "BDRs" : type === "FIIs" ? "FIIs" : "Ações";
  const minDate = localISODate(new Date(Date.now() - 6 * 365 * 86400000));
  const rows = (cashDividends || [])
    .map((d) => ({
      dataCom: String(d.lastDatePrior || "").slice(0, 10),
      dataPgto: String(d.paymentDate || "").slice(0, 10),
      amount: Number(d.rate) || 0,
      label: String(d.label || "").toUpperCase(),
      verified: d.verified !== false
    }))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.dataCom) && /^\d{4}-\d{2}-\d{2}$/.test(d.dataPgto) && d.amount > 0 && d.dataCom >= minDate);
  const seen = new Set();
  const out = [];
  for (const d of rows) {
    // Lançamento "não verificado" duplicando um oficial (mesmas datas) é descartado
    if (!d.verified && rows.some((o) => o.verified && o.dataCom === d.dataCom && o.dataPgto === d.dataPgto)) continue;
    const key = `${d.dataCom}|${d.dataPgto}|${d.amount}|${d.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = DIVIDEND_KIND_LABELS[d.label] || (d.label ? d.label.charAt(0) + d.label.slice(1).toLowerCase() : "Provento");
    out.push({ category, ticker, dataCom: d.dataCom, dataPgto: d.dataPgto, kind, amount: Number(d.amount.toFixed(8)), currency: "BRL", source: "brapi" });
  }
  return out.sort((a, b) => a.dataCom.localeCompare(b.dataCom));
}

function getDividendTickersToLoad() {
  const set = new Set();
  // Prioridade: ativos da carteira e favoritos; depois o resto da agenda e do catálogo da B3
  state.transactions.forEach((tx) => tx.ticker && set.add(String(tx.ticker).toUpperCase()));
  (state.favorites || []).forEach((t) => set.add(String(t).toUpperCase()));
  DIVIDEND_AGENDA_EVENTS.forEach((ev) => set.add(ev.ticker));
  ASSET_CATALOG.forEach((a) => set.add(a.ticker));
  return [...set].filter((t) => {
    const type = state.transactions.find((tx) => String(tx.ticker).toUpperCase() === t)?.type || getAssetInfo(t).type;
    return B3_TYPES.includes(type) && /^[A-Z0-9]{4,7}$/.test(t);
  });
}

async function ensureRealDividends() {
  if (realDividends.loading) return;
  const now = Date.now();
  const missing = getDividendTickersToLoad().filter(
    (t) => !realDividends.byTicker[t] && !(realDividends.failedAt[t] && now - realDividends.failedAt[t] < 30 * 60 * 1000)
  );
  if (!missing.length) return;
  // Proventos oficiais vêm da B3 pelo servidor de dados (a brapi grátis não fornece proventos).
  // Sem servidor: fica a agenda embutida.
  if (!hasDataProxy()) {
    missing.forEach((t) => (realDividends.failedAt[t] = now));
    return;
  }
  realDividends.loading = true;
  try {
    let changed = false;
    for (let i = 0; i < missing.length; i += 10) {
      const batch = missing.slice(i, i + 10);
      const data = await proxyFetch("/dividends", { tickers: batch.join(",") }, 25000);
      const results = data?.results || {};
      for (const t of batch) {
        const row = results[t];
        // ETFs e ativos sem provento na B3 voltam com lista vazia: não usa a agenda embutida para eles
        if (row && Array.isArray(row.events)) {
          realDividends.byTicker[t] = normalizeBrapiDividends(
            t,
            row.events.map((e) => ({ lastDatePrior: e.dataCom, paymentDate: e.dataPgto || "", rate: e.amount, label: e.label }))
          ).map((e) => ({ ...e, source: "B3" }));
          changed = true;
        } else {
          realDividends.failedAt[t] = Date.now();
        }
      }
      if (!data) {
        // sem rede: tenta de novo em 30 minutos
        missing.slice(i).forEach((t) => (realDividends.failedAt[t] = Date.now()));
        break;
      }
    }
    if (changed) {
      realDividends.version++;
      safeLocalSet(REAL_DIVIDENDS_CACHE_KEY, JSON.stringify({ at: Date.now(), byTicker: realDividends.byTicker }));
      scheduleRenderAll();
      if (document.getElementById("view-dividend-agenda")?.classList.contains("active")) renderDividendAgendaView();
      if (document.getElementById("view-asset-detail")?.classList.contains("active")) renderAssetDetailView();
    }
  } finally {
    realDividends.loading = false;
  }
}

// Eventos de proventos: reais (brapi) quando disponíveis; senão, os da lista embutida
function getDividendEvents() {
  if (dividendEventsMemo.version === realDividends.version) return dividendEventsMemo.list;
  const realTickers = new Set(Object.keys(realDividends.byTicker));
  const list = DIVIDEND_AGENDA_EVENTS.filter((ev) => !realTickers.has(ev.ticker));
  Object.values(realDividends.byTicker).forEach((events) => list.push(...events));
  dividendEventsMemo = { version: realDividends.version, list };
  return list;
}

// Só entra provento cuja Data Com é igual ou posterior à compra (quantidade na Data Com > 0).
// A janela "12M" começa na primeira compra quando a carteira tem menos de 1 ano.
function getReceivedDividends() {
  const todayISO = localISODate();
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
  const oneYearAgoISO = localISODate(oneYearAgo);
  const { firstBuyDate } = getPortfolioHistorySummary();
  const windowStart = firstBuyDate && firstBuyDate > oneYearAgoISO ? firstBuyDate : oneYearAgoISO;

  let total = 0;
  let last12m = 0;
  const items = [];
  const upcoming = [];
  const tickersEverHeld = new Set(state.transactions.map((tx) => String(tx.ticker || "").toUpperCase()));
  const currentQty = {};
  for (const pos of getConsolidatedPositions()) currentQty[pos.ticker] = pos.qty;

  for (const ev of getDividendEvents()) {
    if (!tickersEverHeld.has(ev.ticker)) continue;
    const fx = ev.currency === "USD" ? state.dollar.price : 1;
    if (ev.dataPgto > todayISO) {
      // Anunciado e ainda não pago: quantidade na Data Com (se já passou) ou a atual
      const qty = ev.dataCom <= todayISO ? getHeldQty(ev.ticker, ev.dataCom) : currentQty[ev.ticker] || 0;
      if (qty > 0) upcoming.push({ ...ev, qty, amountBRL: ev.amount * qty * fx, confirmed: ev.dataCom <= todayISO });
      continue;
    }
    const qtyAtDataCom = getHeldQty(ev.ticker, ev.dataCom);
    if (qtyAtDataCom <= 0) continue;
    const amountBRL = ev.amount * qtyAtDataCom * fx;
    total += amountBRL;
    if (ev.dataPgto >= windowStart) last12m += amountBRL;
    items.push({ ...ev, qty: qtyAtDataCom, amountBRL });
  }
  return { total, last12m, items, upcoming, windowStart, firstBuyDate, sincePurchase: windowStart !== oneYearAgoISO };
}

function getEnrichedPositions() {
  const positions = getConsolidatedPositions();
  // Base da variação do dia: o que você tinha ontem pelo fechamento anterior + o que comprou hoje
  // pelo preço pago (antes, quem comprou hoje via a variação do dia inteiro, de antes da compra)
  const todayISO = localISODate();
  const yearAgoISO = localISODate(new Date(Date.now() - 365 * 86400000));
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const ledgerYesterday = buildPositionLedger(localISODate(yesterday));
  const todayFlowBRL = {};
  for (const tx of state.transactions) {
    if (tx.date !== todayISO || !tx.ticker) continue;
    const t = String(tx.ticker).toUpperCase();
    const gross = (Number(tx.qty) || 0) * (Number(tx.price) || 0);
    const c = Number(tx.costs) || 0;
    const fx = getTxFxRate(tx);
    todayFlowBRL[t] = (todayFlowBRL[t] || 0) + (tx.op === "venda" ? -(gross - c) * fx : (gross + c) * fx);
  }

  return positions.map((pos) => {
    const usd = isUsdType(pos.type);
    const avgPrice = pos.totalCostNative / pos.qty; // na moeda do ativo
    const info = getAssetInfo(pos.ticker);
    const live = getCurrentQuote(pos.ticker, avgPrice);
    const fxNow = usd ? state.dollar.price : 1;

    const currentTotal = pos.qty * live.price * fxNow; // sempre em R$
    const profit = currentTotal - pos.totalCost;
    const profitPct = pos.totalCost > 0 ? (profit / pos.totalCost) * 100 : 0;
    // Com proventos reais: estimativa = o que o ativo pagou por cota nos últimos 12 meses × sua quantidade
    const realEvents = realDividends.byTicker[pos.ticker];
    let dy = info.dy || 0;
    let estDividend = currentTotal * (dy / 100);
    if (realEvents) {
      const paid12mPerShare = realEvents
        .filter((e) => e.dataCom > yearAgoISO && e.dataCom <= todayISO)
        .reduce((a, e) => a + e.amount, 0);
      estDividend = paid12mPerShare * pos.qty * fxNow;
      dy = live.price > 0 ? (paid12mPerShare / live.price) * 100 : 0;
    }

    const prevClose = live.price / (1 + (Number(live.changePct) || 0) / 100);
    const qtyYesterday = ledgerYesterday[pos.ticker]?.qty || 0;
    const dayBase = Math.max(0, qtyYesterday * prevClose * fxNow + (todayFlowBRL[pos.ticker] || 0));
    const dayGain = dayBase > 0 ? currentTotal - dayBase : 0;

    return {
      ...pos,
      info,
      avgPrice,
      live,
      currency: usd ? "USD" : "BRL",
      currentTotal,
      profit,
      profitPct,
      dy,
      estDividend,
      dayBase,
      dayGain
    };
  });
}

function renderTopMarquee() {
  const track = document.getElementById("ticker-marquee-track");
  if (!track) return;

  const positions = getConsolidatedPositions();
  const items = [];

  const usdUp = state.dollar.changePct >= 0;
  items.push({
    symbol: "DÓLAR",
    priceText: fmtBRL(state.dollar.price),
    varText: fmtPct(state.dollar.changePct),
    isUp: usdUp
  });

  for (const pos of positions) {
    const live = getCurrentQuote(pos.ticker, pos.totalCostNative / pos.qty);

    items.push({
      symbol: escapeHtml(pos.ticker),
      priceText: fmtAssetPrice(live.price, pos.type),
      varText: fmtPct(live.changePct),
      isUp: live.changePct >= 0
    });
  }

  const buildSequence = () =>
    items
      .map((item) => {
        const colorClass = item.isUp ? "up" : "down";
        const arrow = item.isUp ? "▲" : "▼";
        return `
          <span class="ticker-chip">
            <span class="ticker-chip-symbol">${item.symbol}:</span>
            <span class="ticker-chip-price ${colorClass}">${item.priceText}</span>
            <span class="ticker-chip-var ${colorClass}">(${arrow} ${item.varText})</span>
          </span>
          <span class="ticker-sep">•</span>
        `;
      })
      .join("");

  const seq = buildSequence();
  track.innerHTML = seq + seq;

  const durationSec = Math.max(18, items.length * 7);
  track.style.animationDuration = `${durationSec}s`;
}

async function fetchDollarRate() {
  try {
    const usdRes = await fetchWithTimeout("https://economia.awesomeapi.com.br/last/USD-BRL");
    if (usdRes.ok) {
      const usdData = await usdRes.json();
      if (usdData?.USDBRL) {
        state.dollar.price = parseFloat(usdData.USDBRL.bid) || state.dollar.price;
        state.dollar.changePct = parseFloat(usdData.USDBRL.pctChange) || 0;
      }
    }
  } catch (e) {
    console.warn("Erro ao buscar Dólar:", e);
  }
}

// brapi: um ticker por requisição (o plano gratuito não aceita vários de uma vez)
async function fetchBrapiQuote(ticker) {
  try {
    const data = await brapiFetch(`/quote/${encodeURIComponent(ticker)}`, {}, 7000);
    const r = data?.results?.[0];
    if (r && typeof r.regularMarketPrice === "number" && r.regularMarketPrice > 0) {
      return {
        price: r.regularMarketPrice,
        changePct: typeof r.regularMarketChangePercent === "number" ? r.regularMarketChangePercent : 0
      };
    }
  } catch (e) {}
  return null;
}

async function fetchYahooQuote(ticker, type) {
  const symbol = yahooSymbolFor(ticker, type);
  if (!symbol) return null;
  const result = await fetchYahooChart(symbol, "interval=1d&range=5d");
  const meta = result?.meta;
  if (!meta || !(meta.regularMarketPrice > 0)) return null;
  const prev = meta.chartPreviousClose || meta.previousClose || 0;
  return {
    price: meta.regularMarketPrice,
    changePct: prev > 0 ? ((meta.regularMarketPrice - prev) / prev) * 100 : 0
  };
}

// Criptomoedas em R$ pela AwesomeAPI (mesma fonte do dólar, aceita várias de uma vez)
async function fetchCryptoQuotes(tickers) {
  if (!tickers.length) return;
  try {
    const pairs = tickers.map((t) => `${t}-BRL`).join(",");
    const res = await fetchWithTimeout(`https://economia.awesomeapi.com.br/last/${pairs}`);
    if (!res.ok) return;
    const data = await res.json();
    for (const t of tickers) {
      const row = data?.[`${t}BRL`];
      const price = parseFloat(row?.bid);
      if (price > 0) {
        state.liveQuotes[t] = { price, changePct: parseFloat(row.pctChange) || 0 };
      }
    }
  } catch (e) {
    console.warn("Erro ao buscar cotação de cripto:", e);
  }
}

/* TESOURO DIRETO — PREÇOS E TAXAS OFICIAIS (Tesouro Transparente, via servidor de dados)
   Antes: só 2 títulos com preço fixo (o "IPCA+2037" nem existe na lista oficial).
   Agora: todos os títulos do dia, com taxa e PU de compra/resgate. O valor da posição usa o PU de
   compra, que acompanha a marcação a mercado (ANBIMA) — o mesmo critério das corretoras. O PU de
   resgate fica abaixo disso pelo spread do Tesouro e subestimava a carteira. */
const TESOURO_CACHE_KEY = "investe_tesouro_cache_v1";
const TESOURO_TTL_MS = 3 * 60 * 60 * 1000;
const tesouroState = { dataBase: null, at: 0, loading: null, byTicker: {}, priceOnDate: {} };

function isTesouroTicker(ticker) {
  return /^(IPCA\+|SELIC|PREFIXADO|IGPM\+|RENDA\+|EDUCA\+)/.test(String(ticker || "").toUpperCase());
}

// "Tesouro IPCA+ com Juros Semestrais" + 2037-05-15 -> "IPCA+JS2037"
function tesouroTickerFor(tipo, vencimento) {
  const t = String(tipo || "").toUpperCase();
  const y = String(vencimento || "").slice(0, 4);
  const js = t.includes("JUROS SEMESTRAIS") ? "JS" : "";
  if (t.includes("SELIC")) return `SELIC${y}`;
  if (t.includes("IPCA")) return `IPCA+${js}${y}`;
  if (t.includes("IGPM")) return `IGPM+${js}${y}`;
  if (t.includes("PREFIXADO")) return `PREFIXADO${js}${y}`;
  if (t.includes("RENDA+")) return `RENDA+${y}`;
  if (t.includes("EDUCA+")) return `EDUCA+${y}`;
  return null;
}

function tesouroSectorFor(tipo) {
  const t = String(tipo || "").toUpperCase();
  if (t.includes("SELIC")) return "Pós-fixado (Selic)";
  if (t.includes("RENDA+")) return "Renda+ (aposentadoria)";
  if (t.includes("EDUCA+")) return "Educa+ (educação)";
  if (t.includes("IPCA")) return "Inflação (IPCA+)";
  if (t.includes("IGPM")) return "Inflação (IGP-M)";
  return "Prefixado";
}

function applyTesouroTitles(payload) {
  if (!payload || !Array.isArray(payload.titulos) || !payload.titulos.length) return false;
  const byTicker = {};
  for (const r of payload.titulos) {
    const ticker = tesouroTickerFor(r.tipo, r.vencimento);
    if (!ticker || byTicker[ticker] || !(r.puVenda > 0 || r.puCompra > 0)) continue;
    const price = r.puCompra > 0 ? r.puCompra : r.puVenda; // marcação a mercado
    // Variação do dia pelo PU de resgate (o único com valor do dia anterior); a razão é praticamente igual
    const changePct = r.puVendaAnterior > 0 && r.puVenda > 0 ? Number(((r.puVenda / r.puVendaAnterior - 1) * 100).toFixed(2)) : 0;
    byTicker[ticker] = { ...r, ticker, price, changePct, dataBase: payload.dataBase };
  }
  // Tickers antigos sem "JS" (ex.: "IPCA+2037", do catálogo antigo) ficavam sem cotação e a posição
  // era avaliada pelo preço pago. Se só existe a versão com Juros Semestrais daquele ano, é esse título.
  for (const r of Object.values(byTicker)) {
    const legacy = r.ticker.replace(/^(IPCA\+|IGPM\+|PREFIXADO)JS/, "$1");
    if (legacy !== r.ticker && !byTicker[legacy]) byTicker[legacy] = { ...r, ticker: legacy, alias: true, official: r.ticker };
  }
  tesouroState.byTicker = byTicker;
  tesouroState.dataBase = payload.dataBase;

  // Catálogo: atualiza/insere os títulos reais; os antigos que não existem mais ficam sem preço inventado
  for (const entry of ASSET_CATALOG.filter((a) => a.type === "Tesouro Direto")) {
    if (!byTicker[entry.ticker]) {
      entry.tesouroInactive = true;
      entry.price = null; // posição antiga passa a usar o preço pago, não um valor fictício
    }
  }
  for (const r of Object.values(byTicker)) {
    let entry = ASSET_CATALOG.find((a) => a.ticker === r.ticker);
    if (!entry && r.alias) {
      // Apelido sem item no catálogo: só a cotação, para não duplicar o título nas listas
      state.liveQuotes[r.ticker] = { price: r.price, changePct: r.changePct };
      continue;
    }
    if (!entry) {
      entry = {
        ticker: r.ticker, type: "Tesouro Direto", marketCapB: null, pl: null, dy: 0, pvp: null, roe: null,
        netMargin: null, revenueB: null, netProfitB: null, cashB: null, profitGrowth5y: null, revGrowth5y: null,
        neverLostMoney: null, popularityRank: null, color: "#065f46", badge: "TD",
        returns: { "1M": null, "3M": null, "1A": null, "2A": null, "5A": null, "10A": null }
      };
      ASSET_CATALOG.push(entry);
    }
    entry.name = `${r.tipo} ${r.vencimento.slice(0, 4)}`;
    entry.sector = tesouroSectorFor(r.tipo);
    entry.price = r.price;
    entry.changePct = r.changePct;
    entry.tesouroInactive = !!r.alias; // apelido antigo: tem cotação, mas sai das listas (o oficial já aparece)
    entry.tesouro = {
      tipo: r.tipo, vencimento: r.vencimento, taxaCompra: r.taxaCompra, taxaVenda: r.taxaVenda,
      puCompra: r.puCompra, puVenda: r.puVenda, dataBase: payload.dataBase
    };
    state.liveQuotes[r.ticker] = { price: r.price, changePct: r.changePct };
  }
  return true;
}

(function hydrateTesouroCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(TESOURO_CACHE_KEY) || "null");
    if (saved && saved.payload && Date.now() - saved.at < 7 * 24 * 60 * 60 * 1000) {
      // Mesmo vencido o cache serve para abrir rápido; a atualização vem em seguida
      queueMicrotask(() => {
        if (applyTesouroTitles(saved.payload)) tesouroState.at = saved.at;
      });
    }
  } catch (e) {}
})();

function fetchTesouroPrices(force = false) {
  if (!hasDataProxy()) return Promise.resolve(false);
  if (!force && tesouroState.at && Date.now() - tesouroState.at < TESOURO_TTL_MS) return Promise.resolve(true);
  if (tesouroState.loading) return tesouroState.loading;
  tesouroState.loading = proxyFetch("/tesouro", {}, 25000)
    .then((payload) => {
      if (!applyTesouroTitles(payload)) return false;
      tesouroState.at = Date.now();
      safeLocalSet(TESOURO_CACHE_KEY, JSON.stringify({ at: tesouroState.at, payload }));
      scheduleRenderAll();
      if (document.getElementById("view-ranking-detail")?.classList.contains("active")) renderRankingDetailView();
      if (document.getElementById("view-rankings")?.classList.contains("active")) renderRankingsDataStatus();
      return true;
    })
    .finally(() => {
      tesouroState.loading = null;
    });
  return tesouroState.loading;
}

// PU de compra oficial na data da operação (ou no último dia útil antes dela)
async function fetchTesouroPriceOnDate(ticker, dateStr) {
  if (!hasDataProxy() || !dateStr) return null;
  const key = `${ticker}|${dateStr}`;
  if (tesouroState.priceOnDate[key]) return tesouroState.priceOnDate[key];
  const payload = await proxyFetch("/tesouro", { date: dateStr }, 30000);
  const row = (payload?.titulos || []).find((r) => tesouroTickerFor(r.tipo, r.vencimento) === ticker);
  if (!row) return null;
  const price = row.puCompra > 0 ? row.puCompra : row.puVenda;
  if (!(price > 0)) return null;
  const [y, m, d] = String(payload.dataBase).split("-");
  const result = { price: Number(price.toFixed(2)), source: `PU compra ${d}/${m}/${y}` };
  tesouroState.priceOnDate[key] = result;
  return result;
}

async function fetchQuoteForPosition(pos) {
  let quote = canUseBrapi(pos.type) ? await fetchBrapiQuote(pos.ticker) : null;
  if (!quote) quote = await fetchYahooQuote(pos.ticker, pos.type);
  if (quote) state.liveQuotes[pos.ticker] = quote;
}

// Cotações de vários ativos. Com o servidor de dados: até 50 por chamada (Yahoo).
// Sem ele: brapi grátis, um ativo por requisição (o plano grátis recusa lotes com erro 400).
// Devolve os tickers que vieram com preço.
async function fetchBrapiQuotesBatch(tickers, typeOf = {}) {
  const found = new Set();
  const list = [...new Set(tickers.map((t) => String(t).toUpperCase()))].filter((t) => /^[A-Z0-9.^]{1,12}$/.test(t));

  if (hasDataProxy()) {
    const symOf = {};
    list.forEach((t) => {
      const s = yahooSymbolFor(t, typeOf[t] || getAssetInfo(t).type);
      if (s) symOf[s.toUpperCase()] = t;
    });
    const symbols = Object.keys(symOf);
    for (let i = 0; i < symbols.length; i += 50) {
      const data = await proxyFetch("/quote", { symbols: symbols.slice(i, i + 50).join(",") });
      for (const r of data?.results || []) {
        const t = symOf[String(r.symbol || "").toUpperCase()];
        if (t && r.price > 0) {
          state.liveQuotes[t] = { price: r.price, changePct: typeof r.changePct === "number" ? r.changePct : 0 };
          found.add(t);
        }
      }
    }
  }

  for (const t of list.filter((x) => !found.has(x))) {
    const q = await fetchBrapiQuote(t);
    if (q) {
      state.liveQuotes[t] = q;
      found.add(t);
    }
  }
  return found;
}

// Ativos mostrados com preço fora da carteira: favoritos e a lista de preço-alvo dos Insights
const TARGET_BASE_TICKERS = ["ITSA4", "BMGB4", "UGPA3", "WEGE3", "PETR3", "BBAS3", "ITUB4", "VALE3", "TAEE11", "CXSE3", "ISAE4", "KNCR11", "MXRF11", "IVVB11", "AAPL", "NVDA"];

let quotesRefreshPromise = null;
let quotesRefreshPending = false;
let quotesPendingFeedback = false;

// Evita várias atualizações simultâneas: se já há uma em andamento, agenda mais uma rodada ao final
function refreshLiveQuotes(showFeedback = false) {
  if (quotesRefreshPromise) {
    quotesRefreshPending = true;
    quotesPendingFeedback = quotesPendingFeedback || showFeedback;
    return quotesRefreshPromise;
  }
  quotesRefreshPromise = runLiveQuotesRefresh(showFeedback).finally(() => {
    quotesRefreshPromise = null;
    if (quotesRefreshPending) {
      quotesRefreshPending = false;
      const fb = quotesPendingFeedback;
      quotesPendingFeedback = false;
      refreshLiveQuotes(fb);
    }
  });
  return quotesRefreshPromise;
}

async function runLiveQuotesRefresh(showFeedback = false) {
  const btn = document.getElementById("btn-refresh-quotes");
  if (btn) btn.classList.add("spinning");
  const quotesBefore = { ...state.liveQuotes };
  let gotNewQuotes = false;

  try {
    const positions = getConsolidatedPositions().filter((p) => yahooSymbolFor(p.ticker, p.type) !== null);
    // Além da carteira, cota favoritos e a lista de preço-alvo (antes apareciam com preço fixo do catálogo)
    const typeOf = {};
    positions.forEach((p) => (typeOf[p.ticker] = p.type));
    [...(state.favorites || []), ...TARGET_BASE_TICKERS].forEach((t) => {
      const tk = String(t).toUpperCase();
      if (!typeOf[tk]) typeOf[tk] = getAssetInfo(tk).type;
    });
    const allTickers = Object.keys(typeOf).filter((t) => yahooSymbolFor(t, typeOf[t]) !== null);
    allTickers.forEach((t) => quotesAttempted.add(t));
    const cryptoTickers = allTickers.filter((t) => typeOf[t] === "Criptomoedas");
    const brapiTickers = allTickers.filter((t) => canUseBrapi(typeOf[t]));

    // Fontes diferentes em paralelo; a brapi tem fila própria
    await Promise.allSettled([
      fetchMacroRates(),
      fetchDollarRate(),
      fetchMarketIndicesData(),
      fetchCryptoQuotes(cryptoTickers),
      fetchTesouroPrices(),
      (async () => {
        const found = await fetchBrapiQuotesBatch(brapiTickers, typeOf);
        // Reserva: posições da carteira que a brapi não trouxe tentam o Yahoo
        const missing = positions.filter((p) => p.type !== "Criptomoedas" && !found.has(p.ticker));
        await Promise.allSettled(missing.map((pos) => fetchQuoteForPosition(pos)));
      })()
    ]);

    // Só marca como "atualizado" se chegou cotação nova (sem internet, mantém a última e tenta de novo em 2 min)
    gotNewQuotes = Object.keys(state.liveQuotes).some((k) => state.liveQuotes[k] !== quotesBefore[k]);
    if (gotNewQuotes) saveQuotesSnapshot();
    renderAll();
    renderInsightsHub();
    if (document.getElementById("view-insights-market")?.classList.contains("active")) renderMarketPanelView();
    evaluateInsightsPushTriggers();
    if (showFeedback) showToast(gotNewQuotes ? "Cotações e taxas atualizadas!" : "Sem conexão: mantendo a última atualização.");
  } finally {
    if (btn) btn.classList.remove("spinning");
    scheduleNextQuotesRefresh(gotNewQuotes ? 0 : 2 * 60 * 1000);
  }
}

/* ÚLTIMA ATUALIZAÇÃO "TRAVADA" + ATUALIZAÇÃO AUTOMÁTICA A CADA 15 MINUTOS
   Antes, ao abrir, o app mostrava os preços fixos do catálogo (ex.: carteira -2,85%) até as cotações
   chegarem (+1,49%). Agora guarda a última atualização real e abre com ela; a próxima vem sozinha
   15 minutos depois da anterior (ou na hora, se já passou disso), sem trocar por números de referência. */
const QUOTES_SNAPSHOT_KEY = "investe_quotes_snapshot_v1";
const QUOTES_REFRESH_MS = 15 * 60 * 1000;
let lastQuotesRefreshAt = 0;
const quotesAttempted = new Set();
let nextQuotesRefreshTimer = null;

function saveQuotesSnapshot() {
  lastQuotesRefreshAt = Date.now();
  const indices = {};
  Object.entries(MARKET_INDICES_CATALOG).forEach(([k, it]) => {
    if (it.isLive) {
      indices[k] = { points: it.points, prevClose: it.prevClose, changePct: it.changePct, open: it.open, high: it.high, low: it.low, marketTime: it.marketTime || null, series: it.series };
    }
  });
  safeLocalSet(
    QUOTES_SNAPSHOT_KEY,
    JSON.stringify({ at: lastQuotesRefreshAt, liveQuotes: state.liveQuotes, dollar: state.dollar, macro: state.macro, indices })
  );
  renderQuotesUpdatedLabel();
}

function hydrateQuotesSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem(QUOTES_SNAPSHOT_KEY) || "null");
    if (!snap || !snap.at || Date.now() - snap.at > 7 * 24 * 60 * 60 * 1000) return;
    lastQuotesRefreshAt = snap.at;
    state.liveQuotes = { ...(snap.liveQuotes || {}), ...state.liveQuotes };
    if (snap.dollar?.price > 0) state.dollar = { ...state.dollar, ...snap.dollar };
    if (snap.macro) state.macro = { ...state.macro, ...snap.macro };
    Object.entries(snap.indices || {}).forEach(([k, v]) => {
      const it = MARKET_INDICES_CATALOG[k];
      if (it && v?.points > 0) Object.assign(it, v, { isLive: true });
    });
  } catch (e) {
    // snapshot corrompido: segue com a atualização normal
  }
}

function renderQuotesUpdatedLabel() {
  const label = document.getElementById("refresh-quotes-label");
  if (!label || !lastQuotesRefreshAt) return;
  const d = new Date(lastQuotesRefreshAt);
  const sameDay = localISODate(d) === localISODate();
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  label.textContent = sameDay ? `Atualizado às ${time}` : `Atualizado ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${time}`;
  label.parentElement?.setAttribute("title", "Atualizar cotações agora");
}

// Agenda a próxima atualização para 15 min depois da última (com o app aberto e visível)
function scheduleNextQuotesRefresh(minWaitMs = 0) {
  clearTimeout(nextQuotesRefreshTimer);
  const wait = Math.max(60 * 1000, minWaitMs, (lastQuotesRefreshAt || 0) + QUOTES_REFRESH_MS - Date.now());
  nextQuotesRefreshTimer = setTimeout(() => {
    if (document.visibilityState === "visible" && state.user?.uid) refreshLiveQuotes(false);
    else scheduleNextQuotesRefresh();
  }, wait);
}

// Só busca de novo se a última atualização passou de 15 min ou se algum ativo da carteira ainda não tem cotação
function refreshQuotesIfStale() {
  const stale = Date.now() - lastQuotesRefreshAt >= QUOTES_REFRESH_MS;
  // (ativo que já foi tentado e não tem cotação em fonte nenhuma não força nova busca a cada abertura)
  const missing = getConsolidatedPositions().some(
    (p) => yahooSymbolFor(p.ticker, p.type) !== null && !(state.liveQuotes[p.ticker]?.price > 0) && !quotesAttempted.has(p.ticker)
  );
  if (stale || missing) return refreshLiveQuotes(false);
  renderQuotesUpdatedLabel();
  scheduleNextQuotesRefresh();
  return Promise.resolve();
}

function getStorageKey(suffix) {
  const uid = state.user?.uid || "guest";
  return `investe_${uid}_${suffix}`;
}

// localStorage pode estar cheio ou bloqueado (modo privado): nunca deixa isso quebrar o app
function safeLocalSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn("Não foi possível salvar no armazenamento local:", key, e);
  }
}

function readLocalJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch (e) {
    return fallback;
  }
}

// Agrupa várias chamadas de renderização seguidas em um único quadro (snapshots do Firestore
// e atualizações de cotação costumam chegar juntos)
// (setTimeout em vez de requestAnimationFrame: o rAF fica congelado com a aba em segundo plano)
let renderAllTimer = null;
function scheduleRenderAll() {
  if (renderAllTimer) return;
  renderAllTimer = setTimeout(() => {
    renderAllTimer = null;
    renderAll();
  }, 16);
}

function applyCachedUserData() {
  const p = readLocalJSON(getStorageKey("profile"), null);
  if (p) state.profile = { ...state.profile, ...p, prefs: { ...state.profile.prefs, ...(p.prefs || {}) } };
  const savedPortfolios = readLocalJSON(getStorageKey("portfolios"), null);
  if (Array.isArray(savedPortfolios) && savedPortfolios.length > 0) state.portfolios = savedPortfolios;
  const savedGoals = readLocalJSON(getStorageKey("goals"), null);
  if (savedGoals) state.allocationGoals = { ...DEFAULT_GOALS, ...savedGoals };
  const savedFavs = readLocalJSON(getStorageKey("favs"), null);
  if (Array.isArray(savedFavs)) state.favorites = savedFavs;
  const savedActivePid = localStorage.getItem(getStorageKey("active_pid"));
  if (savedActivePid && state.portfolios.some((pf) => pf.id === savedActivePid)) {
    state.activePortfolioId = savedActivePid;
  }
  if (!state.portfolios.some((pf) => pf.id === state.activePortfolioId)) {
    state.activePortfolioId = state.portfolios[0].id;
  }
}

// Volta o estado ao padrão (usado no logout, para não vazar dados de uma conta para outra)
function resetUserState() {
  state.profile = JSON.parse(JSON.stringify(DEFAULT_PROFILE));
  state.portfolios = [{ id: "rico", name: "RICO" }];
  state.activePortfolioId = "rico";
  state.transactions = [];
  state.allocationGoals = { ...DEFAULT_GOALS };
  state.favorites = [];
  state.customTargetPrices = {};
}

let unsubscribeUserDoc = null;
let unsubscribeTxCol = null;

function stopCloudListeners() {
  if (unsubscribeUserDoc) {
    unsubscribeUserDoc();
    unsubscribeUserDoc = null;
  }
  if (unsubscribeTxCol) {
    unsubscribeTxCol();
    unsubscribeTxCol = null;
  }
}

async function loadUserData() {
  const uid = state.user?.uid;
  if (!uid) return;

  if (firebaseReady && db) {
    const userRef = doc(db, "users", uid);
    if (unsubscribeUserDoc) unsubscribeUserDoc();

    unsubscribeUserDoc = onSnapshot(
      userRef,
      async (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (data.profile) {
            state.profile = {
              ...state.profile,
              ...data.profile,
              prefs: { ...state.profile.prefs, ...(data.profile.prefs || {}) }
            };
          }
          if (Array.isArray(data.portfolios) && data.portfolios.length > 0) {
            state.portfolios = data.portfolios;
          }
          if (data.allocationGoals) {
            state.allocationGoals = { ...DEFAULT_GOALS, ...data.allocationGoals };
          }
          if (Array.isArray(data.favorites)) {
            state.favorites = data.favorites;
          }
          if (
            data.activePortfolioId &&
            state.portfolios.some((p) => p.id === data.activePortfolioId) &&
            state.activePortfolioId !== data.activePortfolioId
          ) {
            state.activePortfolioId = data.activePortfolioId;
            subscribePortfolioTransactions();
          }

          if (!state.portfolios.some((p) => p.id === state.activePortfolioId)) {
            state.activePortfolioId = state.portfolios[0].id;
            subscribePortfolioTransactions();
          }

          safeLocalSet(getStorageKey("profile"), JSON.stringify(state.profile));
          safeLocalSet(getStorageKey("portfolios"), JSON.stringify(state.portfolios));
          safeLocalSet(getStorageKey("goals"), JSON.stringify(state.allocationGoals));
          safeLocalSet(getStorageKey("favs"), JSON.stringify(state.favorites));
          safeLocalSet(getStorageKey("active_pid"), state.activePortfolioId);

          syncProfileUI();
          scheduleRenderAll();
        } else {
          try {
            await setDoc(userRef, {
              profile: state.profile,
              portfolios: state.portfolios,
              activePortfolioId: state.activePortfolioId,
              allocationGoals: state.allocationGoals,
              favorites: [],
              updatedAt: serverTimestamp()
            });
          } catch (writeErr) {
            console.error("Erro ao criar perfil inicial no Firestore:", writeErr);
            showToast("Erro Firebase (" + (writeErr.code || "permissão") + ") ao criar perfil na nuvem.");
          }
        }
      },
      (err) => {
        console.error("Erro ao sincronizar documento do usuário no Firestore:", err);
        showToast("Falha na nuvem (" + (err.code || "permissão") + "). Verifique regras do Firestore.");
        applyCachedUserData();
        syncProfileUI();
        scheduleRenderAll();
      }
    );

    syncProfileUI();
    subscribePortfolioTransactions();
  } else {
    applyCachedUserData();
    syncProfileUI();
    await loadPortfolioTransactions();
    scheduleRenderAll();
  }
}

function syncProfileUI() {
  const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(state.profile.name)}&background=181a20&color=fff`;
  const avatarUrl = state.profile.photo || fallbackAvatar;

  document.getElementById("greeting-title").textContent = `${getGreeting()}, ${state.profile.name}!`;
  document.getElementById("menu-user-name").textContent = state.profile.name;
  document.getElementById("menu-user-email").textContent = state.user?.email || "";
  document.getElementById("user-avatar").src = avatarUrl;
  document.getElementById("menu-avatar").src = avatarUrl;

  const accAvatar = document.getElementById("account-settings-avatar");
  if (accAvatar) accAvatar.src = avatarUrl;
  const accEmail = document.getElementById("account-settings-email");
  if (accEmail) accEmail.textContent = state.user?.email || "";
  const accName = document.getElementById("acc-full-name");
  if (accName) accName.value = state.profile.name || "";
  const accPhone = document.getElementById("acc-phone");
  if (accPhone) accPhone.value = state.profile.phone || "";

  const p = state.profile.prefs || {};
  if (document.getElementById("pref-keep-logged")) document.getElementById("pref-keep-logged").checked = !!p.keepLogged;
  if (document.getElementById("pref-biometry")) document.getElementById("pref-biometry").checked = !!p.biometry;
  if (document.getElementById("pref-notif-dividends")) document.getElementById("pref-notif-dividends").checked = !!p.notifDividends;
  if (document.getElementById("pref-notif-news")) document.getElementById("pref-notif-news").checked = !!p.notifNews;
  if (document.getElementById("pref-notif-comments")) document.getElementById("pref-notif-comments").checked = !!p.notifComments;
}

async function saveUserProfile() {
  safeLocalSet(getStorageKey("profile"), JSON.stringify(state.profile));
  syncProfileUI();
  if (firebaseReady && db && state.user?.uid) {
    // Não bloqueia a tela esperando o servidor (sem internet a promessa só resolve ao reconectar)
    setDoc(doc(db, "users", state.user.uid), { profile: state.profile, updatedAt: serverTimestamp() }, { merge: true }).catch((e) => {
      console.error("Erro ao salvar perfil no Firestore:", e);
      showToast("Perfil salvo só localmente (erro Firebase: " + (e.code || "permissão") + ")");
    });
  }
}

function subscribePortfolioTransactions() {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  if (!uid || !pid || !firebaseReady || !db) return;

  if (unsubscribeTxCol) unsubscribeTxCol();

  const colRef = collection(db, "users", uid, "portfolios", pid, "transactions");
  unsubscribeTxCol = onSnapshot(
    colRef,
    (snap) => {
      // Ignora snapshots atrasados de uma carteira que já não está ativa
      if (pid !== state.activePortfolioId) return;
      // Mantém lançamentos que só existem neste aparelho (salvos quando a nuvem falhou)
      const localOnly = readLocalJSON(getStorageKey(`tx_${pid}`), []).filter((t) => t && t.localOnly);
      const cloudTx = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      state.transactions = [...cloudTx, ...localOnly];
      safeLocalSet(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
      scheduleRenderAll();
      if (localOnly.length && !snap.metadata.fromCache) syncLocalOnlyTransactions(uid, pid, localOnly);
      refreshQuotesIfStale(); // ativo novo vindo da nuvem (outro aparelho) já ganha cotação
    },
    (err) => {
      console.error("Erro ao sincronizar lançamentos:", err);
      showToast("Erro ao ler nuvem (" + (err.code || "permissão") + "). Mostrando dados locais.");
      if (pid !== state.activePortfolioId) return;
      state.transactions = readLocalJSON(getStorageKey(`tx_${pid}`), []);
      scheduleRenderAll();
    }
  );
}

async function loadPortfolioTransactions() {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  if (!uid || !pid) return;

  // Mostra imediatamente o que está salvo no aparelho (evita exibir as ordens da carteira anterior)
  state.transactions = readLocalJSON(getStorageKey(`tx_${pid}`), []);

  if (firebaseReady && db) {
    subscribePortfolioTransactions();
  }
}

// Envia para a nuvem os lançamentos que ficaram "só neste aparelho" quando o Firebase falhou.
// Antes eles nunca subiam: sumiam ao trocar de celular ou limpar o navegador.
const localOnlySyncInFlight = new Set();
let localOnlySyncBlocked = false;

function syncLocalOnlyTransactions(uid, pid, localOnly) {
  if (localOnlySyncBlocked || !firebaseReady || !db) return;
  const colRef = collection(db, "users", uid, "portfolios", pid, "transactions");
  for (const tx of localOnly) {
    if (localOnlySyncInFlight.has(tx.id)) continue;
    localOnlySyncInFlight.add(tx.id);
    const { id, localOnly: _flag, ...data } = tx;
    // Sai da lista local antes de enviar (o Firestore já mostra a cópia da nuvem na hora; evita aparecer em dobro)
    const key = getStorageKey(`tx_${pid}`);
    safeLocalSet(key, JSON.stringify(readLocalJSON(key, []).filter((t) => t.id !== id)));
    if (pid === state.activePortfolioId) state.transactions = state.transactions.filter((t) => t.id !== id);
    addDoc(colRef, { ...data, createdAt: serverTimestamp() })
      .catch((e) => {
        console.warn("Lançamento local ainda não enviado para a nuvem:", e);
        localOnlySyncBlocked = true; // ex.: regras do Firestore bloqueando; tenta de novo na próxima abertura
        // Devolve para a lista local para não perder o lançamento
        safeLocalSet(key, JSON.stringify([...readLocalJSON(key, []), tx]));
        if (pid === state.activePortfolioId && !state.transactions.some((t) => t.id === id)) state.transactions.push(tx);
      })
      .finally(() => {
        localOnlySyncInFlight.delete(tx.id);
        scheduleRenderAll();
      });
  }
}

function saveTransactionLocally(tx, pid) {
  const localTx = { id: `tx_${tx.createdAtMs || Date.now()}`, ...tx, localOnly: true };
  state.transactions.push(localTx);
  safeLocalSet(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
  scheduleRenderAll();
}

async function saveTransaction(tx) {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  const txData = { ...tx, createdAtMs: Date.now() };

  if (firebaseReady && db && uid) {
    const colRef = collection(db, "users", uid, "portfolios", pid, "transactions");
    // Não espera a confirmação do servidor: o Firestore já mostra o lançamento na hora
    // (antes, sem internet, o formulário ficava travado esperando para sempre).
    addDoc(colRef, { ...txData, createdAt: serverTimestamp() }).catch((e) => {
      console.error("Erro ao gravar lançamento no Firestore:", e);
      showToast("Aviso: salvo só neste aparelho (erro Firebase: " + (e.code || "permissão") + ")");
      saveTransactionLocally(txData, pid);
    });
    return;
  }

  saveTransactionLocally(txData, pid);
}

async function deleteTransactionById(txId) {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) return;

  const opLabel = tx.op === "venda" ? "venda" : "compra";
  if (!window.confirm(`Excluir a ${opLabel} de ${tx.qty} ${tx.ticker} em ${fmtShortDateBR(tx.date)}? Essa ação não pode ser desfeita.`)) {
    return;
  }

  state.transactions = state.transactions.filter((t) => t.id !== txId);
  safeLocalSet(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
  scheduleRenderAll();

  if (tx.localOnly) {
    showToast("Lançamento removido");
    return;
  }

  if (firebaseReady && db && uid) {
    try {
      showToast("Lançamento removido");
      await deleteDoc(doc(db, "users", uid, "portfolios", pid, "transactions", txId));
    } catch (e) {
      console.error("Erro ao excluir lançamento no Firestore:", e);
      showToast("Erro ao excluir na nuvem: " + (e.code || "permissão"));
    }
  } else {
    showToast("Lançamento removido");
  }
}

/* CORREÇÃO DE LANÇAMENTOS DO TESOURO
   O catálogo antigo tinha "IPCA+2037" com preço fictício de ~R$ 1.520 por título. Quem lançou por ele
   ficou com "1 título a R$ 1.500", quando na verdade comprou ~0,35 título de ~R$ 4.300. Com a cotação
   oficial, a posição passava a valer 1 título inteiro. A correção mantém o valor investido e recalcula
   a quantidade pelo preço oficial do dia da compra, já no código oficial do título. */
function tesouroOfficialTicker(ticker) {
  const t = String(ticker || "").toUpperCase();
  const row = tesouroState.byTicker[t];
  return row?.official || t;
}

function findSuspectTesouroTxs() {
  return state.transactions.filter((tx) => {
    if (!isTesouroTicker(tx.ticker) || tx.op === "venda") return false;
    const pu = state.liveQuotes[tesouroOfficialTicker(tx.ticker)]?.price;
    const price = Number(tx.price) || 0;
    // Preço por título menor que metade do PU oficial: a quantidade foi lançada como "1 = valor investido"
    return pu > 0 && price > 0 && price < pu * 0.5;
  });
}

function renderTesouroFixCard() {
  const card = document.getElementById("tesouro-fix-card");
  if (!card) return;
  const suspects = findSuspectTesouroTxs();
  if (!suspects.length) {
    card.style.display = "none";
    card.innerHTML = "";
    return;
  }
  const total = suspects.reduce((a, tx) => a + (Number(tx.qty) || 0) * (Number(tx.price) || 0), 0);
  const names = [...new Set(suspects.map((tx) => getAssetInfo(tesouroOfficialTicker(tx.ticker)).name || tx.ticker))];
  card.style.display = "";
  card.innerHTML = `
    <div style="display:flex; flex-direction:column; gap:10px;">
      <div style="display:flex; gap:10px; align-items:flex-start;">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--amber-line)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0; margin-top:1px;"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
        <div style="display:flex; flex-direction:column; gap:4px;">
          <h4 style="margin:0; font-size:14px;">Quantidade do Tesouro a corrigir</h4>
          <span style="font-size:13px; color:var(--text-muted); line-height:1.45;">
            ${escapeHtml(names.join(", "))}: o lançamento de <span class="sensitive-val">${fmtBRL(total)}</span> foi feito como se 1 título valesse esse valor.
            Um título custa cerca de <span class="sensitive-val">${fmtBRL(state.liveQuotes[tesouroOfficialTicker(suspects[0].ticker)]?.price || 0)}</span>, então a posição aparece maior do que é.
            A correção mantém o valor investido e calcula a quantidade real pelo preço oficial do Tesouro no dia da compra.
          </span>
        </div>
      </div>
      <button type="button" id="btn-fix-tesouro" class="btn-primary-full">Corrigir quantidade</button>
    </div>`;
  document.getElementById("btn-fix-tesouro").addEventListener("click", fixSuspectTesouroTxs);
}

async function fixSuspectTesouroTxs() {
  const btn = document.getElementById("btn-fix-tesouro");
  const suspects = findSuspectTesouroTxs();
  if (!suspects.length) return;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Buscando o preço do dia da compra…";
  }
  const plans = [];
  for (const tx of suspects) {
    const official = tesouroOfficialTicker(tx.ticker);
    let pu = null;
    try {
      pu = (await fetchTesouroPriceOnDate(official, tx.date))?.price || null;
    } catch (e) {
      pu = null;
    }
    if (!(pu > 0)) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Corrigir quantidade";
      }
      showToast(`Não achei o preço oficial de ${fmtShortDateBR(tx.date)}. Tente de novo em instantes.`);
      return;
    }
    const invested = (Number(tx.qty) || 0) * (Number(tx.price) || 0);
    // Tesouro vende em frações de 0,01 título; o preço é recalculado para o valor investido não mudar
    const qty = Math.max(0.01, Math.round((invested / pu) * 100) / 100);
    plans.push({ tx, official, qty, price: Number((invested / qty).toFixed(6)) });
  }

  const lines = plans.map((p) => `• ${p.official}: ${fmtQty(p.tx.qty)} → ${fmtQty(p.qty)} título(s), ${fmtBRL(p.qty * p.price)} investidos`).join("\n");
  if (!window.confirm(`Corrigir ${plans.length === 1 ? "este lançamento" : "estes lançamentos"}?\n\n${lines}\n\nSe a quantidade da sua corretora for diferente, depois é só excluir e lançar de novo.`)) {
    renderTesouroFixCard();
    return;
  }

  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  for (const { tx, official, qty, price } of plans) {
    const { id, localOnly, createdAt, createdAtMs, ...rest } = tx;
    await saveTransaction({ ...rest, ticker: official, type: "Tesouro Direto", qty, price });
    state.transactions = state.transactions.filter((t) => t.id !== id);
    safeLocalSet(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
    if (!localOnly && firebaseReady && db && uid) {
      try {
        await deleteDoc(doc(db, "users", uid, "portfolios", pid, "transactions", id));
      } catch (e) {
        console.error("Erro ao remover o lançamento antigo do Tesouro:", e);
        showToast("O lançamento antigo não saiu da nuvem; exclua-o em Lançamentos");
      }
    }
  }
  scheduleRenderAll();
  showToast("Tesouro corrigido");
}

function switchActiveView(viewId) {
  const topbar = document.getElementById("main-topbar");
  const subViews = [
    "category-assets",
    "asset-detail",
    "dividend-agenda",
    "ranking-detail",
    "insights",
    "insights-market",
    "insights-index-detail",
    "insights-indicator",
    "insights-targets",
    "tool-simulator",
    "tool-renda-fixa",
    "tool-radar",
    "tool-compare",
    "tool-insiders",
    "library",
    "book-detail",
    "knowledge-note",
    "menu",
    "account-settings",
    "favorites",
    "latest-news",
    "recommended-portfolios",
    "calculators",
    "calculator-detail",
    "beginner-guide"
  ];
  if (topbar) {
    topbar.classList.toggle("hidden", subViews.includes(viewId));
  }

  document.body.classList.toggle("menu-surface-white", viewId === "menu");

  document.querySelectorAll(".view-section").forEach((v) => v.classList.remove("active"));
  document.getElementById(`view-${viewId}`)?.classList.add("active");

  let navTarget = viewId;
  if (viewId === "category-assets") navTarget = "carteira";
  if (viewId === "dividend-agenda") navTarget = ["menu", "insights"].includes(state.agendaReturnView) ? state.agendaReturnView : "home";
  if (viewId === "ranking-detail") navTarget = "rankings";
  if (["insights", "insights-market", "insights-index-detail", "insights-indicator", "insights-targets", "tool-simulator", "tool-renda-fixa", "tool-radar", "tool-compare", "tool-insiders"].includes(viewId)) {
    navTarget = "insights";
  }
  if (["library", "book-detail", "knowledge-note"].includes(viewId)) navTarget = state.libraryReturnView === "insights" ? "insights" : "menu";
  if (viewId === "rankings" && state.rankingReturnView === "insights-market") navTarget = "insights";
  if (viewId === "asset-detail") {
    if (state.detailReturnView === "dividend-agenda") navTarget = "home";
    else if (state.detailReturnView === "ranking-detail") navTarget = "rankings";
    else if (["insights", "insights-targets", "insights-market", "tool-compare", "tool-insiders"].includes(state.detailReturnView)) navTarget = "insights";
    else if (state.detailReturnView === "favorites" || state.detailReturnView === "recommended-portfolios") navTarget = "menu";
    else if (state.detailReturnView === "busca") navTarget = "busca";
    else navTarget = "carteira";
  }
  if ([
    "account-settings",
    "favorites",
    "latest-news",
    "recommended-portfolios",
    "calculators",
    "calculator-detail",
    "beginner-guide"
  ].includes(viewId)) {
    navTarget = "menu";
  }
  if (["calculators", "calculator-detail"].includes(viewId) && state.calcReturnView === "insights") navTarget = "insights";
  if (viewId === "rankings" && state.rankingReturnView === "insights") navTarget = "insights";

  document.querySelectorAll("[data-view]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-view") === navTarget);
  });

  if (viewId === "insights") {
    renderInsightsHub();
  }
  // Pela barra de navegação a tela de rankings abria vazia (os cards só eram montados vindo do Menu/Home)
  if (viewId === "rankings") {
    renderRankingsHubView();
  }
  resizeVisibleCharts();
}

/* AGENDA DE DIVIDENDOS */
function openDividendAgendaView(category = "Ações", returnTo = "home") {
  state.agendaCategory = category;
  state.agendaReturnView = returnTo;
  state.agendaDateType = "datacom";
  state.agendaYear = new Date().getFullYear();
  state.agendaMonth = new Date().getMonth();
  state.agendaSearchQuery = "";
  const searchInput = document.getElementById("agenda-search-input");
  if (searchInput) searchInput.value = "";
  document.getElementById("agenda-search-box")?.classList.add("hidden");

  renderDividendAgendaView();
  switchActiveView("dividend-agenda");
  ensureRealDividends();
  renderAgendaEarnings();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderDividendAgendaView() {
  document.querySelectorAll("#agenda-category-pills .tab-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-agenda-tab") === state.agendaCategory);
  });

  document.querySelectorAll("[data-agenda-datetype]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-agenda-datetype") === state.agendaDateType);
  });

  const monthLabel = document.getElementById("agenda-current-month-label");
  if (monthLabel) {
    monthLabel.textContent = `${MONTHS_PT[state.agendaMonth]} ${state.agendaYear}`;
  }

  const targetYm = `${state.agendaYear}-${String(state.agendaMonth + 1).padStart(2, "0")}`;
  const query = (state.agendaSearchQuery || "").trim().toUpperCase();

  const events = getDividendEvents().filter((ev) => {
    if (ev.category !== state.agendaCategory) return false;
    const refDate = state.agendaDateType === "datacom" ? ev.dataCom : ev.dataPgto;
    if (!refDate.startsWith(targetYm)) return false;
    if (query) {
      const info = getAssetInfo(ev.ticker);
      if (!ev.ticker.includes(query) && !info.name.toUpperCase().includes(query)) {
        return false;
      }
    }
    return true;
  }).sort((a, b) => {
    const dA = state.agendaDateType === "datacom" ? a.dataCom : a.dataPgto;
    const dB = state.agendaDateType === "datacom" ? b.dataCom : b.dataPgto;
    return dA.localeCompare(dB);
  });

  const container = document.getElementById("agenda-events-list");
  if (!container) return;

  if (events.length === 0) {
    container.innerHTML = `<p class="empty-state">Nenhum pagamento previsto em ${state.agendaCategory} para ${MONTHS_PT[state.agendaMonth]} de ${state.agendaYear}.</p>`;
    return;
  }

  container.innerHTML = events
    .map((ev) => {
      const info = getAssetInfo(ev.ticker);
      return `
        <div class="agenda-event-row" data-agenda-ticker="${escapeHtml(ev.ticker)}">
          <div class="agenda-col-asset">
            <span class="asset-logo-badge" style="background:${info.color}">${escapeHtml(info.badge)}</span>
            <span class="agenda-ticker-label">${escapeHtml(ev.ticker)}</span>
          </div>
          <div class="agenda-col-date">
            <span class="agenda-sub-lbl">Data Com</span>
            <span class="agenda-date-val">${fmtShortDateBR(ev.dataCom)}</span>
          </div>
          <div class="agenda-col-date">
            <span class="agenda-sub-lbl">Pgto</span>
            <span class="agenda-date-val">${fmtShortDateBR(ev.dataPgto)}</span>
          </div>
          <div class="agenda-col-val">
            <span class="agenda-sub-lbl">${escapeHtml(ev.kind)}</span>
            <span class="agenda-amount-val">${fmtPerShare(ev.amount, ev.currency)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("[data-agenda-ticker]").forEach((row) => {
    row.addEventListener("click", () => {
      const ticker = row.getAttribute("data-agenda-ticker");
      openAssetDetailView(ticker, "dividend-agenda");
    });
  });
}

/* FAVORITOS */
function renderFavoritesView() {
  const container = document.getElementById("favorites-list-container");
  if (!container) return;

  if (state.favorites.length === 0) {
    container.innerHTML = `<p class="empty-state">Nenhum ativo favoritado ainda. Abra qualquer ativo e toque no ícone de coração no topo.</p>`;
    return;
  }

  container.innerHTML = state.favorites
    .map((ticker) => {
      const info = getAssetInfo(ticker);
      const live = getCurrentQuote(ticker);
      const safeTicker = escapeHtml(ticker);
      return `
        <div class="position-row" style="cursor:pointer;" data-fav-open="${safeTicker}">
          <div class="asset-cell-ticker">
            <span class="asset-logo-badge" style="background:${info.color}">${escapeHtml(info.badge)}</span>
            <div class="pos-left">
              <strong>${safeTicker}</strong>
              <span>${escapeHtml(info.name)} • ${escapeHtml(info.type)}</span>
            </div>
          </div>
          <div class="pos-right">
            <strong>${live.price > 0 ? fmtAssetPrice(live.price, info.type) : "—"}</strong>
            <span class="${live.changePct >= 0 ? "var-up" : "var-down"}">${fmtPct(live.changePct)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("[data-fav-open]").forEach((row) => {
    row.addEventListener("click", () => {
      openAssetDetailView(row.getAttribute("data-fav-open"), "favorites");
    });
  });
}

/* CARTEIRAS RECOMENDADAS */
function renderRecommendedPortfoliosView() {
  const container = document.getElementById("recommended-portfolios-list");
  if (!container) return;

  container.innerHTML = RECOMMENDED_PORTFOLIOS.map(
    (rec) => `
      <div class="card">
        <h3 class="section-subtitle">${rec.title}</h3>
        <p class="muted-sub" style="margin-bottom: 12px; line-height:1.45;">${rec.profile}</p>
        <div class="agenda-home-chips">
          ${rec.assets
            .map((t) => `<button class="agenda-chip-btn" data-rec-ticker="${t}">${t}</button>`)
            .join("")}
        </div>
      </div>
    `
  ).join("");

  container.querySelectorAll("[data-rec-ticker]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openAssetDetailView(btn.getAttribute("data-rec-ticker"), "recommended-portfolios");
    });
  });
}

/* CALCULADORAS */
function openCalculatorDetail(calcType) {
  const titles = {
    "primeiro-milhao": "Meu Primeiro Milhão",
    "juros-simples": "Juros Simples",
    "juros-compostos": "Juros Compostos",
    "porcentagem": "Porcentagem",
    "meta": "Tempo até a meta",
    "renda-dividendos": "Renda com dividendos"
  };
  if (calcType === "renda-dividendos") renderRendaDividendosHint();

  document.getElementById("calc-detail-title").textContent = titles[calcType] || "Calculadora";
  document.querySelectorAll(".calc-pane").forEach((p) => p.classList.add("hidden"));
  document.getElementById(`calc-pane-${calcType}`)?.classList.remove("hidden");

  switchActiveView("calculator-detail");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function calculatePrimeiroMilhao() {
  const initial = Math.max(0, parsePtNumber(document.getElementById("pm-initial").value));
  const rawRate = Math.max(0, parsePtNumber(document.getElementById("pm-rate").value));
  const ratePeriod = document.getElementById("pm-rate-period").value;
  const target = 1000000;

  const monthlyRate =
    ratePeriod === "anual"
      ? Math.pow(1 + rawRate / 100, 1 / 12) - 1
      : rawRate / 100;

  const resBox = document.getElementById("pm-result-card");

  if (state.pmCalcMode === "tempo") {
    const monthly = Math.max(0, parsePtNumber(document.getElementById("pm-monthly").value));
    if (initial >= target) {
      resBox.innerHTML = `<p class="muted-sub">Você já atingiu R$ 1.000.000,00 com seu patrimônio atual.</p>`;
      resBox.classList.remove("hidden");
      return;
    }
    if (monthly <= 0 && monthlyRate <= 0) {
      showToast("Informe a taxa de juros ou o aporte mensal.");
      return;
    }

    let balance = initial;
    let months = 0;
    const maxMonths = 1200;
    while (balance < target && months < maxMonths) {
      balance = balance * (1 + monthlyRate) + monthly;
      months++;
    }

    if (months >= maxMonths) {
      resBox.innerHTML = `<p class="muted-sub">Com esses parâmetros levaria mais de 100 anos. Aumente o aporte ou a taxa.</p>`;
      resBox.classList.remove("hidden");
      return;
    }

    const years = Math.floor(months / 12);
    const remMonths = months % 12;
    const totalInvested = initial + monthly * months;
    const totalInterest = Math.max(0, balance - totalInvested);

    const timeText =
      years > 0
        ? `${years} ${years === 1 ? "ano" : "anos"}${remMonths > 0 ? ` e ${remMonths} ${remMonths === 1 ? "mês" : "meses"}` : ""}`
        : `${remMonths} ${remMonths === 1 ? "mês" : "meses"}`;

    resBox.innerHTML = `
      <span class="kpi-label">Tempo estimado para atingir R$ 1 milhão</span>
      <div class="calc-result-highlight">${timeText} (${months} meses)</div>
      <div class="position-row"><div class="pos-left"><span>Total investido</span></div><div class="pos-right"><span>${fmtBRL(totalInvested)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Total em juros</span></div><div class="pos-right"><span class="var-up">${fmtBRL(totalInterest)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Patrimônio acumulado</span></div><div class="pos-right"><span>${fmtBRL(balance)}</span></div></div>
    `;
    resBox.classList.remove("hidden");
  } else {
    const years = Math.max(1, parseInt(document.getElementById("pm-years").value, 10) || 10);
    const months = years * 12;
    let neededMonthly = 0;

    if (monthlyRate <= 0) {
      neededMonthly = Math.max(0, (target - initial) / months);
    } else {
      const fvInitial = initial * Math.pow(1 + monthlyRate, months);
      const remaining = Math.max(0, target - fvInitial);
      const factor = (Math.pow(1 + monthlyRate, months) - 1) / monthlyRate;
      neededMonthly = factor > 0 ? remaining / factor : 0;
    }

    const totalInvested = initial + neededMonthly * months;
    const totalInterest = Math.max(0, target - totalInvested);

    resBox.innerHTML = `
      <span class="kpi-label">Aporte mensal necessário por ${years} ${years === 1 ? "ano" : "anos"}</span>
      <div class="calc-result-highlight">${fmtBRL(neededMonthly)} / mês</div>
      <div class="position-row"><div class="pos-left"><span>Total desembolsado</span></div><div class="pos-right"><span>${fmtBRL(totalInvested)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Total em juros</span></div><div class="pos-right"><span class="var-up">${fmtBRL(totalInterest)}</span></div></div>
    `;
    resBox.classList.remove("hidden");
  }
}

function calculateJurosSimples() {
  const initial = Math.max(0, parsePtNumber(document.getElementById("js-initial").value));
  const rawRate = Math.max(0, parsePtNumber(document.getElementById("js-rate").value));
  const ratePeriod = document.getElementById("js-rate-period").value;
  const timeVal = Math.max(1, parseInt(document.getElementById("js-time").value, 10) || 1);
  const timeUnit = document.getElementById("js-time-unit").value;

  const months = timeUnit === "anos" ? timeVal * 12 : timeVal;
  const monthlyRate = ratePeriod === "anual" ? (rawRate / 100) / 12 : rawRate / 100;

  const interest = initial * monthlyRate * months;
  const finalAmount = initial + interest;

  const resBox = document.getElementById("js-result-card");
  resBox.innerHTML = `
    <span class="kpi-label">Valor total final (Juros Simples)</span>
    <div class="calc-result-highlight">${fmtBRL(finalAmount)}</div>
    <div class="position-row"><div class="pos-left"><span>Valor inicial</span></div><div class="pos-right"><span>${fmtBRL(initial)}</span></div></div>
    <div class="position-row"><div class="pos-left"><span>Total em juros</span></div><div class="pos-right"><span class="var-up">${fmtBRL(interest)}</span></div></div>
  `;
  resBox.classList.remove("hidden");
}

function calculateJurosCompostos() {
  const initial = Math.max(0, parsePtNumber(document.getElementById("jc-initial").value));
  const monthly = Math.max(0, parsePtNumber(document.getElementById("jc-monthly").value));
  const rawRate = Math.max(0, parsePtNumber(document.getElementById("jc-rate").value));
  const ratePeriod = document.getElementById("jc-rate-period").value;
  const timeVal = Math.max(1, parseInt(document.getElementById("jc-time").value, 10) || 1);
  const timeUnit = document.getElementById("jc-time-unit").value;

  const months = timeUnit === "anos" ? timeVal * 12 : timeVal;
  const monthlyRate =
    ratePeriod === "anual"
      ? Math.pow(1 + rawRate / 100, 1 / 12) - 1
      : rawRate / 100;

  let balance = initial;
  for (let i = 0; i < months; i++) {
    balance = balance * (1 + monthlyRate) + monthly;
  }

  const totalInvested = initial + monthly * months;
  const interest = Math.max(0, balance - totalInvested);

  const resBox = document.getElementById("jc-result-card");
  resBox.innerHTML = `
    <span class="kpi-label">Valor total final (${months} meses)</span>
    <div class="calc-result-highlight">${fmtBRL(balance)}</div>
    <div class="position-row"><div class="pos-left"><span>Valor total investido</span></div><div class="pos-right"><span>${fmtBRL(totalInvested)}</span></div></div>
    <div class="position-row"><div class="pos-left"><span>Total ganho em juros</span></div><div class="pos-right"><span class="var-up">${fmtBRL(interest)}</span></div></div>
  `;
  resBox.classList.remove("hidden");
}

function calculatePorcentagem() {
  const a = parsePtNumber(document.getElementById("pct-val-a").value);
  const b = parsePtNumber(document.getElementById("pct-val-b").value);
  const resBox = document.getElementById("pct-result-card");

  if (state.pctCalcMode === "of") {
    const result = (a / 100) * b;
    resBox.innerHTML = `
      <span class="kpi-label">${fmtPlainPct(a)} de ${fmtBRL(b)}</span>
      <div class="calc-result-highlight">${fmtBRL(result)}</div>
      <div class="position-row"><div class="pos-left"><span>Valor + ${fmtPlainPct(a)}</span></div><div class="pos-right"><span class="var-up">${fmtBRL(b + result)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Valor - ${fmtPlainPct(a)}</span></div><div class="pos-right"><span class="var-down">${fmtBRL(b - result)}</span></div></div>
    `;
  } else {
    if (a === 0) {
      showToast("Informe um valor inicial diferente de zero.");
      return;
    }
    const diff = b - a;
    const pct = (diff / a) * 100;
    resBox.innerHTML = `
      <span class="kpi-label">Variação percentual de ${fmtBRL(a)} para ${fmtBRL(b)}</span>
      <div class="calc-result-highlight" style="color:${pct >= 0 ? "var(--green)" : "var(--red)"}">${fmtPct(pct)}</div>
      <div class="position-row"><div class="pos-left"><span>Diferença absoluta</span></div><div class="pos-right"><span>${fmtBRL(diff)}</span></div></div>
    `;
  }
  resBox.classList.remove("hidden");
}

function renderPortfolioSelectors() {
  const select = document.getElementById("portfolio-select");
  select.innerHTML = state.portfolios
    .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === state.activePortfolioId ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
    .join("");

  const activeObj = state.portfolios.find((p) => p.id === state.activePortfolioId) || state.portfolios[0];
  document.getElementById("home-portfolio-name").textContent = activeObj.name;
  document.getElementById("carteira-header-name").textContent = `Carteira ${activeObj.name}`;

  const manageList = document.getElementById("portfolios-manage-list");
  if (manageList) {
    manageList.innerHTML = state.portfolios
      .map(
        (p) => `
        <div class="position-row">
          <div class="pos-left"><strong>${escapeHtml(p.name)}</strong><span>${p.id === state.activePortfolioId ? "Ativa agora" : "Carteira secundária"}</span></div>
          <button type="button" class="btn-dark-xs" data-select-portfolio="${escapeHtml(p.id)}" ${p.id === state.activePortfolioId ? "disabled" : ""}>${p.id === state.activePortfolioId ? "Aberta" : "Abrir"}</button>
        </div>`
      )
      .join("");
  }
}

async function selectPortfolio(pid) {
  if (!pid || !state.portfolios.some((p) => p.id === pid)) return;
  state.activePortfolioId = pid;
  safeLocalSet(getStorageKey("active_pid"), pid);
  if (firebaseReady && db && state.user?.uid) {
    setDoc(doc(db, "users", state.user.uid), { activePortfolioId: pid, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
  }
  await loadPortfolioTransactions();
  renderAll();
  refreshQuotesIfStale(); // só busca o que falta (a última atualização continua valendo)
}

window.__selectPortfolio = selectPortfolio;

function renderCategoryCards(enriched, totalCurrent) {
  const container = document.getElementById("category-cards-container");
  if (!container) return;

  if (enriched.length === 0) {
    container.innerHTML = `
      <div class="card">
        <p class="empty-state">Nenhum ativo lançado nesta carteira ainda. Toque em + para adicionar.</p>
      </div>`;
    return;
  }

  const grouped = {};
  for (const pos of enriched) {
    const cat = pos.type || "Ações";
    if (!grouped[cat]) {
      grouped[cat] = {
        type: cat,
        items: [],
        totalCost: 0,
        totalCurrent: 0,
        dayGain: 0,
        dayBase: 0
      };
    }
    grouped[cat].items.push(pos);
    grouped[cat].totalCost += pos.totalCost;
    grouped[cat].totalCurrent += pos.currentTotal;
    grouped[cat].dayGain += pos.dayGain || 0;
    grouped[cat].dayBase += pos.dayBase || 0;
  }

  const categories = Object.values(grouped).sort(
    (a, b) => (CATEGORY_META[a.type]?.order || 99) - (CATEGORY_META[b.type]?.order || 99)
  );

  container.innerHTML = categories
    .map((g) => {
      const meta = CATEGORY_META[g.type] || { label: g.type, icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>' };
      const rentPct = g.totalCost > 0 ? ((g.totalCurrent - g.totalCost) / g.totalCost) * 100 : 0;
      const dayVarPct = g.dayBase > 0 ? (g.dayGain / g.dayBase) * 100 : 0;
      const sharePct = totalCurrent > 0 ? Math.round((g.totalCurrent / totalCurrent) * 100) : 0;
      const goalPct = Math.round(Number(state.allocationGoals[g.type] ?? 25));

      const rentClass = rentPct > 0 ? "up" : rentPct < 0 ? "down" : "";
      const varClass = dayVarPct > 0 ? "up" : dayVarPct < 0 ? "down" : "";
      const rentArrow = rentPct > 0 ? " ↗" : rentPct < 0 ? " ↘" : "";
      const varArrow = dayVarPct > 0 ? " ▲" : dayVarPct < 0 ? " ▼" : "";

      return `
        <div class="category-summary-card" data-open-category="${g.type}">
          <div class="cat-card-top">
            <div class="cat-card-title-group">
              <span class="cat-icon-circle">${meta.icon}</span>
              <h3 class="cat-card-name">${meta.label} <span class="cat-card-count">(${g.items.length})</span></h3>
            </div>
            <span class="cat-chevron">›</span>
          </div>
          <div class="cat-metrics-4col">
            <div class="cat-metric-col">
              <span class="cat-metric-lbl">Valor total</span>
              <span class="cat-metric-val sensitive-val">${fmtCompactBRL(g.totalCurrent)}</span>
            </div>
            <div class="cat-metric-col">
              <span class="cat-metric-lbl">Rentabilidade</span>
              <span class="cat-metric-val ${rentClass}">${fmtPlainPct(rentPct)}${rentArrow}</span>
            </div>
            <div class="cat-metric-col">
              <span class="cat-metric-lbl">Variação</span>
              <span class="cat-metric-val ${varClass}">${fmtPlainPct(dayVarPct)}${varArrow}</span>
            </div>
            <div class="cat-metric-col">
              <span class="cat-metric-lbl">% na Carteira:</span>
              <span class="cat-metric-val">${sharePct}% / ${goalPct}%</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("[data-open-category]").forEach((card) => {
    card.addEventListener("click", () => {
      const cat = card.getAttribute("data-open-category");
      openCategoryAssetsView(cat);
    });
  });
}

function openCategoryAssetsView(categoryType) {
  state.selectedCategory = categoryType;
  renderCategoryAssetsView();
  switchActiveView("category-assets");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderCategoryAssetsView() {
  const enriched = getEnrichedPositions();
  const activeTypes = [...new Set(enriched.map((p) => p.type))];
  const pillTypes = activeTypes.length > 0 ? activeTypes : Object.keys(CATEGORY_META);

  if (!pillTypes.includes(state.selectedCategory) && pillTypes.length > 0) {
    state.selectedCategory = pillTypes[0];
  }

  const pillsContainer = document.getElementById("category-filter-pills");
  pillsContainer.innerHTML = pillTypes
    .map((t) => {
      const meta = CATEGORY_META[t] || { label: t, icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>' };
      const isActive = t === state.selectedCategory;
      return `
        <button class="tab-pill ${isActive ? "active" : ""}" data-cat-pill="${t}">
          <span>${meta.icon}</span>
          <span>${meta.label}</span>
        </button>`;
    })
    .join("");

  pillsContainer.querySelectorAll("[data-cat-pill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedCategory = btn.getAttribute("data-cat-pill");
      renderCategoryAssetsView();
    });
  });

  const filtered = enriched.filter((p) => p.type === state.selectedCategory);
  const { field, dir } = state.categorySort;
  const mult = dir === "asc" ? 1 : -1;

  filtered.sort((a, b) => {
    if (field === "ticker") return a.ticker.localeCompare(b.ticker) * mult;
    if (field === "qty") return (a.qty - b.qty) * mult;
    return (a.currentTotal - b.currentTotal) * mult;
  });

  const tbody = document.getElementById("category-assets-tbody");
  if (filtered.length === 0) {
    tbody.innerHTML = `<p class="empty-state">Nenhum ativo nesta categoria.</p>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (pos) => `
      <div class="asset-table-row" data-open-detail="${escapeHtml(pos.ticker)}">
        <div class="asset-cell-ticker">
          <span class="asset-logo-badge" style="background:${pos.info.color}">${escapeHtml(pos.info.badge)}</span>
          <span class="asset-ticker-text">${escapeHtml(pos.ticker)}</span>
        </div>
        <div class="asset-cell-qty">${fmtQty(pos.qty)}</div>
        <div class="asset-cell-saldo sensitive-val">${fmtBRL(pos.currentTotal)}</div>
      </div>`
    )
    .join("");

  tbody.querySelectorAll("[data-open-detail]").forEach((row) => {
    row.addEventListener("click", () => {
      const ticker = row.getAttribute("data-open-detail");
      openAssetDetailView(ticker, "category-assets");
    });
  });
}

/* ABRE DETALHES DA COTA / ATIVO */
function openAssetDetailView(ticker, returnTo = "carteira") {
  state.selectedTickerDetail = ticker.toUpperCase();
  state.detailReturnView = returnTo;
  state.detailPeriod = "1A";
  state.detailQuoteMode = "ajustada";
  state.detailRealReturn = false;

  document.querySelectorAll("#detail-subtabs .tab-pill").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-dtab") === "visao");
  });
  document.querySelectorAll(".detail-tab-pane").forEach((p) => {
    p.classList.toggle("active", p.id === "dtab-visao");
  });
  document.querySelectorAll("[data-quote-mode]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-quote-mode") === "ajustada");
  });
  document.querySelectorAll("#detail-period-pills .period-pill").forEach((p) => {
    p.classList.toggle("active", p.getAttribute("data-range") === "1A");
  });

  const realToggle = document.getElementById("toggle-real-return");
  if (realToggle) realToggle.checked = false;

  renderAssetDetailView();
  switchActiveView("asset-detail");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Cotação ao vivo do ativo aberto quando ele não está na carteira/favoritos (antes mostrava o preço do catálogo)
const detailQuoteRequested = {};

function renderAssetDetailView() {
  const ticker = state.selectedTickerDetail;
  if (!ticker) return;
  const typeForQuote = getAssetInfo(ticker).type;
  const canQuote = canUseBrapi(typeForQuote) || typeForQuote === "Criptomoedas";
  if (!state.liveQuotes[ticker] && canQuote && Date.now() - (detailQuoteRequested[ticker] || 0) > 5 * 60 * 1000) {
    detailQuoteRequested[ticker] = Date.now();
    const request =
      typeForQuote === "Criptomoedas"
        ? fetchCryptoQuotes([ticker]).then(() => new Set(state.liveQuotes[ticker] ? [ticker] : []))
        : fetchBrapiQuotesBatch([ticker]);
    request.then((found) => {
      if (found.has(ticker) && state.selectedTickerDetail === ticker) renderAssetDetailView();
    });
  }

  const enriched = getEnrichedPositions().find((p) => p.ticker === ticker);
  const info = enriched?.info || getAssetInfo(ticker);
  const assetType = enriched?.type || info.type;
  const live = getCurrentQuote(ticker, enriched?.avgPrice || 0);
  const fmtNum2 = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v).toFixed(2).replace(".", ",") : "—");

  const logoEl = document.getElementById("detail-asset-logo");
  logoEl.textContent = info.badge;
  logoEl.style.background = info.color;

  document.getElementById("detail-ticker").textContent = ticker;
  document.getElementById("detail-company-name").textContent = info.name;

  const favBtn = document.getElementById("btn-fav-asset");
  const isFav = state.favorites.includes(ticker);
  favBtn.innerHTML = isFav ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>';
  favBtn.classList.toggle("active", isFav);

  // Retornos reais (histórico); enquanto carregam mostra "…"; sem histórico disponível, o catálogo de referência
  const isTesouro = assetType === "Tesouro Direto";
  const rr = isTesouro ? { status: "failed" } : getRealReturns(ticker, assetType);
  const quoteMode = state.detailQuoteMode === "padrao" ? "padrao" : "ajustada";
  const retFor = (mode, key) => {
    if (rr.status === "ok") return rr.data?.[mode]?.[key] ?? null;
    if (rr.status === "loading") return undefined;
    if (isTesouro) return null; // não há série histórica de preço do título: nada de número inventado
    return info.returns?.[key] ?? null;
  };
  const fmtRet = (v) => (v === undefined ? "…" : v === null ? "—" : fmtPlainPct(v));

  // Variação (12 meses) = só o preço, de hoje contra o fechamento de 1 ano atrás
  const var12m = retFor("padrao", "1A");
  document.getElementById("det-cotacao").textContent = live.price > 0 ? fmtAssetPrice(live.price, assetType) : "—";

  const var12mEl = document.getElementById("det-var-12m");
  var12mEl.textContent = typeof var12m === "number" ? `${fmtPlainPct(var12m)} ${var12m >= 0 ? "▲" : "▼"}` : fmtRet(var12m);
  var12mEl.className = `var-pill-badge ${typeof var12m === "number" ? (var12m >= 0 ? "up" : "down") : ""}`;

  // Fundamentos: reais (brapi) quando disponíveis; DY pelos proventos pagos nos últimos 12 meses
  const fund = getRealFundamentals(ticker, assetType);
  const fd = fund.status === "ok" ? fund.data : null;
  const fundLoading = fund.status === "loading";
  const pick = (realVal, catalogVal) => (fd ? realVal : fundLoading ? undefined : catalogVal);
  const showNum = (v, suffix = "") => (v === undefined ? "…" : v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${fmtNum2(v)}${suffix}`);
  const divEvents = realDividends.byTicker[ticker];
  let dyShown;
  if (divEvents) {
    const yearAgo = localISODate(new Date(Date.now() - 365 * 86400000));
    const today = localISODate();
    const paid = divEvents.filter((e) => e.dataCom > yearAgo && e.dataCom <= today).reduce((a, e) => a + e.amount, 0);
    dyShown = live.price > 0 ? (paid / live.price) * 100 : null;
  } else {
    dyShown = pick(fd?.dy ?? null, info.dy ?? null);
  }
  document.getElementById("det-pl").textContent = showNum(pick(fd?.pl ?? null, info.pl ?? null));
  document.getElementById("det-dy").textContent = showNum(dyShown, "%");
  document.getElementById("det-pvp").textContent = showNum(pick(fd?.pvp ?? null, info.pvp ?? null));
  document.getElementById("det-roe").textContent = showNum(pick(fd?.roe ?? null, info.roe ?? null), "%");

  // Tesouro Direto: no lugar de P/L, DY, P/VP e ROE mostra taxas, preço de compra e vencimento oficiais
  const fundCells = { "det-pl": "P/L", "det-dy": "DY", "det-pvp": "P/VP", "det-roe": "ROE" };
  const td = isTesouro ? info.tesouro : null;
  const tdLabels = { "det-pl": "Taxa de compra", "det-dy": "Taxa de resgate", "det-pvp": "Preço de compra", "det-roe": "Vencimento" };
  Object.entries(fundCells).forEach(([id, label]) => {
    const cell = document.getElementById(id)?.closest(".fund-cell");
    const span = cell?.querySelector(".fund-label span");
    const dot = cell?.querySelector(".info-dot");
    if (span) span.textContent = isTesouro ? tdLabels[id] : label;
    if (dot) dot.style.display = isTesouro ? "none" : "";
  });
  if (isTesouro) {
    document.getElementById("det-pl").textContent = td ? fmtTdRate(td.taxaCompra) : "—";
    document.getElementById("det-dy").textContent = td ? fmtTdRate(td.taxaVenda) : "—";
    document.getElementById("det-pvp").textContent = td && td.puCompra > 0 ? fmtBRL(td.puCompra) : "—";
    document.getElementById("det-roe").textContent = td ? td.vencimento.split("-").reverse().join("/") : "—";
    if (!td && !tesouroState.at && hasDataProxy()) fetchTesouroPrices().then((ok) => ok && state.selectedTickerDetail === ticker && renderAssetDetailView());
  }

  const ipcaAnnual = state.macro.ipca || 4.63;
  const periodYears = { "1M": 1 / 12, "3M": 0.25, "1A": 1, "2A": 2, "5A": 5, "10A": 10 };
  const periodMap = {
    "1M": "ret-1m",
    "3M": "ret-3m",
    "1A": "ret-1a",
    "2A": "ret-2a",
    "5A": "ret-5a",
    "10A": "ret-10a"
  };

  Object.entries(periodMap).forEach(([pKey, elId]) => {
    const rawRet = retFor(quoteMode, pKey);
    let displayRet = rawRet;
    if (typeof rawRet === "number" && state.detailRealReturn) {
      const yrs = periodYears[pKey];
      const inflationFactor = Math.pow(1 + ipcaAnnual / 100, yrs);
      displayRet = (((1 + rawRet / 100) / inflationFactor) - 1) * 100;
    }
    const el = document.getElementById(elId);
    if (el) {
      el.textContent = fmtRet(displayRet);
      el.className = `ret-val ${typeof displayRet === "number" ? (displayRet >= 0 ? "up" : "down") : ""}`;
    }
  });
  const adjNote = document.querySelector("#dtab-visao .adjusted-note-box p");
  if (adjNote) {
    adjNote.textContent =
      quoteMode === "ajustada"
        ? "Rentabilidade ajustada por grupamentos, desdobramentos, bonificações e proventos."
        : "Rentabilidade pela cotação padrão: só a variação do preço, sem proventos.";
  }

  const periodLabels = {
    "7D": "7 dias",
    "30D": "30 dias",
    "6M": "6 meses",
    "1A": "1 ano",
    "5A": "5 anos",
    "10A": "10 anos"
  };
  const periodPctMap =
    rr.status === "ok"
      ? rr.data[quoteMode]
      : isTesouro
      ? {} // título do Tesouro: sem série histórica, não simula com número de referência
      : {
          "7D": (info.returns?.["1M"] || 0) * 0.25,
          "30D": info.returns?.["1M"] || 0,
          "6M": ((info.returns?.["3M"] || 0) + (info.returns?.["1A"] || 0)) / 2,
          "1A": info.returns?.["1A"] || 0,
          "5A": info.returns?.["5A"] || 0,
          "10A": info.returns?.["10A"] || 0
        };
  const selRaw = periodPctMap?.[state.detailPeriod];
  const selPct = typeof selRaw === "number" ? selRaw : 0;
  const simEl = document.getElementById("sim-100-text");
  if (rr.status === "loading") {
    simEl.textContent = `Calculando quanto R$ 100,00 investidos há ${periodLabels[state.detailPeriod]} valeriam hoje…`;
  } else if (typeof selRaw !== "number") {
    simEl.textContent = `Não há histórico de ${periodLabels[state.detailPeriod]} para ${ticker}.`;
  } else {
    simEl.textContent = `Se você tivesse investido R$ 100,00 há ${periodLabels[state.detailPeriod]}, hoje você teria: ${fmtBRL(100 * (1 + selPct / 100))}`;
  }

  renderAssetHistoryChart(ticker, live.price, selPct, assetType);

  const safeTicker = escapeHtml(ticker);
  const posCard = document.getElementById("detail-my-position-card");
  if (posCard) {
    if (!enriched) {
      posCard.innerHTML = `<p class="empty-state">Você ainda não possui posição ativa de ${safeTicker} nesta carteira.</p>`;
    } else {
      const varCls = enriched.profit >= 0 ? "var-up" : "var-down";
      posCard.innerHTML = `
        <h3 class="section-subtitle">Sua Posição em ${safeTicker}</h3>
        <div class="position-row"><div class="pos-left"><span>Quantidade</span></div><div class="pos-right"><span>${fmtCotas(enriched.qty)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Preço Médio</span></div><div class="pos-right"><span>${fmtAssetPrice(enriched.avgPrice, assetType)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Valor Aplicado</span></div><div class="pos-right"><span class="sensitive-val">${fmtBRL(enriched.totalCost)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Saldo Atual</span></div><div class="pos-right"><span class="sensitive-val">${fmtBRL(enriched.currentTotal)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Resultado</span></div><div class="pos-right"><span class="${varCls}">${fmtBRL(enriched.profit)} (${fmtPct(enriched.profitPct)})</span></div></div>
      `;
    }
  }

  const provCard = document.getElementById("detail-asset-proventos-card");
  if (provCard) {
    const qty = enriched?.qty || 1;
    const fxNow = isUsdType(assetType) ? state.dollar.price : 1;
    const todayISO = localISODate();
    const yearAgoISO = localISODate(new Date(Date.now() - 365 * 86400000));
    const tickerEvents = getDividendEvents().filter((e) => e.ticker === ticker);
    const hasReal = !!realDividends.byTicker[ticker];
    // Com proventos reais: DY e provento/cota dos últimos 12 meses (pela Data Com); sem eles, o DY de referência
    const paid12m = tickerEvents.filter((e) => e.dataCom > yearAgoISO && e.dataCom <= todayISO).reduce((a, e) => a + e.amount, 0);
    const annualPerShare = hasReal ? paid12m * fxNow : live.price * fxNow * ((info.dy || 0) / 100);
    const dy12m = hasReal ? (live.price > 0 ? (paid12m / live.price) * 100 : 0) : info.dy || 0;
    // Próximos pagamentos + os dos últimos 12 meses (antes listava todos, sem ordem)
    const shownEvents = tickerEvents
      .filter((e) => e.dataPgto >= yearAgoISO)
      .sort((a, b) => b.dataPgto.localeCompare(a.dataPgto));
    const upcomingHtml = shownEvents
      .map(
        (ev) => `
              <div class="position-row">
                <div class="pos-left">
                  <span>${escapeHtml(ev.kind)} • Data Com ${fmtShortDateBR(ev.dataCom)}</span>
                  <span>${ev.dataPgto > todayISO ? "Pagamento em" : "Pago em"} ${fmtShortDateBR(ev.dataPgto)}</span>
                </div>
                <div class="pos-right">
                  <span class="${ev.dataPgto > todayISO ? "" : "var-up"}">${fmtPerShare(ev.amount, ev.currency)} / cota</span>
                </div>
              </div>`
      )
      .join("");

    provCard.innerHTML = `
      <h3 class="section-subtitle">Proventos • ${safeTicker}</h3>
      <div class="position-row"><div class="pos-left"><span>Dividend Yield (12M)</span></div><div class="pos-right"><span>${fmtNum2(dy12m)}%</span></div></div>
      <div class="position-row"><div class="pos-left"><span>${hasReal ? "Proventos / cota (12M)" : "Provento estimado / cota (12M)"}</span></div><div class="pos-right"><span>${fmtBRL(annualPerShare)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Projeção anual na sua posição</span></div><div class="pos-right"><span class="var-up sensitive-val">${fmtBRL(annualPerShare * qty)}</span></div></div>
      ${upcomingHtml ? `<h3 class="section-subtitle" style="margin:14px 0 8px;">Pagamentos (últimos 12 meses e próximos)</h3>${upcomingHtml}` : ""}
    `;
  }
}

function renderAssetHistoryChart(ticker, currentPrice, periodPct, assetType = getAssetInfo(ticker).type) {
  const ctx = document.getElementById("chart-asset-history");
  if (!ctx || !window.Chart) return;

  const period = state.detailPeriod;
  const mode = state.detailQuoteMode;
  const cacheKey = `${ticker}|${period}|${mode}`;

  // 1) Histórico real já baixado: desenha direto
  if (assetHistoryCache[cacheKey]) {
    drawAssetHistoryChart(assetHistoryCache[cacheKey].labels, assetHistoryCache[cacheKey].series, assetType);
    return;
  }

  // 2) Enquanto o histórico real carrega, mostra a curva estimada (comportamento original)
  const sim = buildSimulatedAssetHistory(ticker, currentPrice, periodPct);
  drawAssetHistoryChart(sim.labels, sim.series, assetType);

  fetchRealAssetHistory(ticker, assetType, period, mode).then((real) => {
    if (!real) return;
    assetHistoryCache[cacheKey] = real;
    const stillSame =
      state.selectedTickerDetail === ticker && state.detailPeriod === period && state.detailQuoteMode === mode;
    if (stillSame) drawAssetHistoryChart(real.labels, real.series, assetType);
  });
}

/* VARIAÇÃO / RENTABILIDADE REAIS DO ATIVO
   Antes a "Variação (12 meses)", a grade de rentabilidade (1M…10A) e o "Se você tivesse investido R$ 100"
   usavam números fixos do catálogo (ex.: WEGE3 +41,5% quando o real era ~+4%). Agora vêm do histórico real:
   "padrao" = só preço; "ajustada" = preço ajustado por proventos, desdobramentos e grupamentos. */
const RETURN_PERIOD_DAYS = { "7D": 7, "1M": 30, "30D": 30, "3M": 91, "6M": 182, "1A": 365, "2A": 730, "5A": 1825, "10A": 3650 };
const REAL_RETURNS_CACHE_KEY = "investe_returns_cache_v1";
const REAL_RETURNS_TTL_MS = 6 * 60 * 60 * 1000;
const realReturnsCache = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(REAL_RETURNS_CACHE_KEY) || "{}");
    const fresh = {};
    Object.entries(saved).forEach(([t, v]) => {
      if (v && v.data && Date.now() - v.at < REAL_RETURNS_TTL_MS) fresh[t] = { status: "ok", at: v.at, data: v.data };
    });
    return fresh;
  } catch (e) {
    return {};
  }
})();

function computeReturnsFromBars(bars, nowPrice) {
  const sorted = bars.filter((b) => b.close > 0 && b.ts > 0).sort((a, b) => a.ts - b.ts);
  if (sorted.length < 2) return null;
  const last = sorted[sorted.length - 1];
  const nowClose = nowPrice > 0 ? nowPrice : last.close;
  const nowAdj = (last.adj > 0 ? last.adj : last.close) * (nowClose / last.close);
  const nowTs = Date.now() / 1000;
  const out = { padrao: {}, ajustada: {} };
  for (const [key, days] of Object.entries(RETURN_PERIOD_DAYS)) {
    const target = nowTs - days * 86400;
    if (sorted[0].ts > target + 20 * 86400) continue; // histórico não chega tão longe: fica "—"
    let ref = sorted[0];
    for (const b of sorted) {
      if (b.ts <= target) ref = b;
      else break;
    }
    out.padrao[key] = Number(((nowClose / ref.close - 1) * 100).toFixed(2));
    out.ajustada[key] = Number(((nowAdj / (ref.adj > 0 ? ref.adj : ref.close) - 1) * 100).toFixed(2));
  }
  return out;
}

async function loadRealReturns(ticker, type) {
  const nowPrice = state.liveQuotes[ticker]?.price || 0;
  let daily = [];
  let monthly = [];

  if (canUseBrapi(type) && !hasDataProxy()) {
    // brapi grátis: no máximo 3 meses (dá 7D/1M/3M; 12 meses em diante precisa do servidor de dados)
    const toBars = (data) =>
      (data?.results?.[0]?.historicalDataPrice || []).map((h) => ({ ts: h.date, close: h.close, adj: h.adjustedClose }));
    daily = toBars(await brapiFetch(`/quote/${encodeURIComponent(ticker)}`, { range: "3mo", interval: "1d" }));
  } else if (type === "Criptomoedas") {
    try {
      const res = await fetchWithTimeout(`https://economia.awesomeapi.com.br/json/daily/${encodeURIComponent(ticker)}-BRL/3650`);
      const rows = res.ok ? await res.json() : [];
      if (Array.isArray(rows)) daily = rows.map((r) => ({ ts: Number(r.timestamp), close: parseFloat(r.bid), adj: parseFloat(r.bid) }));
    } catch (e) {
      // sem histórico
    }
  }

  if (!daily.length && !monthly.length) {
    const symbol = yahooSymbolFor(ticker, type);
    if (symbol) {
      const toBars = (result) => {
        const ts = result?.timestamp || [];
        const closes = result?.indicators?.quote?.[0]?.close || [];
        const adj = result?.indicators?.adjclose?.[0]?.adjclose || [];
        return ts.map((t, i) => ({ ts: t, close: closes[i], adj: adj[i] }));
      };
      daily = toBars(await fetchYahooChart(symbol, "range=1y&interval=1d"));
      if (daily.length) monthly = toBars(await fetchYahooChart(symbol, "range=10y&interval=1mo"));
    }
  }

  // Diário para o último ano + mensal para os períodos longos
  const firstDailyTs = daily.length ? Math.min(...daily.map((b) => b.ts)) : Infinity;
  const bars = [...monthly.filter((b) => b.ts < firstDailyTs), ...daily];
  return computeReturnsFromBars(bars, nowPrice);
}

// { status: "ok" | "loading" | "failed", data }. Dispara o carregamento na primeira vez.
function getRealReturns(ticker, type) {
  const entry = realReturnsCache[ticker];
  if (entry && (entry.status !== "failed" || Date.now() - entry.at < 30 * 60 * 1000)) return entry;
  realReturnsCache[ticker] = { status: "loading", at: Date.now(), data: null };
  loadRealReturns(ticker, type)
    .catch(() => null)
    .then((data) => {
      realReturnsCache[ticker] = data ? { status: "ok", at: Date.now(), data } : { status: "failed", at: Date.now(), data: null };
      if (data) {
        const toSave = {};
        Object.entries(realReturnsCache).forEach(([t, v]) => {
          if (v.status === "ok") toSave[t] = { at: v.at, data: v.data };
        });
        safeLocalSet(REAL_RETURNS_CACHE_KEY, JSON.stringify(toSave));
      }
      if (state.selectedTickerDetail === ticker && document.getElementById("view-asset-detail")?.classList.contains("active")) {
        renderAssetDetailView();
      }
      if (data && document.getElementById("view-ranking-detail")?.classList.contains("active")) renderRankingDetailView();
    });
  return realReturnsCache[ticker];
}

/* FUNDAMENTOS REAIS (P/L, P/VP, ROE, DY) pela brapi — antes vinham fixos do catálogo */
const REAL_FUND_CACHE_KEY = "investe_fundamentals_cache_v1";
const REAL_FUND_TTL_MS = 24 * 60 * 60 * 1000;
const realFundamentalsCache = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(REAL_FUND_CACHE_KEY) || "{}");
    const fresh = {};
    Object.entries(saved).forEach(([t, v]) => {
      if (v && v.data && Date.now() - v.at < REAL_FUND_TTL_MS) fresh[t] = { status: "ok", at: v.at, data: v.data };
    });
    return fresh;
  } catch (e) {
    return {};
  }
})();

function getRealFundamentals(ticker, type) {
  if (!canUseBrapi(type)) return { status: "failed" };
  const entry = realFundamentalsCache[ticker];
  if (entry && (entry.status !== "failed" || Date.now() - entry.at < 30 * 60 * 1000)) return entry;
  realFundamentalsCache[ticker] = { status: "loading", at: Date.now(), data: null };
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  // Servidor de dados: P/L, P/VP, ROE e DY reais (Yahoo). Sem ele: brapi grátis (só P/L; módulos são pagos)
  const symbol = yahooSymbolFor(ticker, type);
  const request = hasDataProxy() && symbol
    ? proxyFetch("/fundamentals", { symbols: symbol }, 25000).then((j) => {
        const f = j?.results?.[symbol];
        if (f && f.price > 0) {
          rankingData.byTicker[ticker] = { at: Date.now(), data: f }; // aproveita nos rankings
          // P/L incoerente do Yahoo (ex.: PSSA3 = 0,00): recalcula pela empresa inteira (valor de mercado ÷ lucro)
          const pl = f.pl >= 1 ? f.pl : f.marketCap > 0 && f.netProfit > 0 ? f.marketCap / f.netProfit : null;
          return { results: [{ priceEarnings: pl, defaultKeyStatistics: { priceToBook: f.pvp, dividendYield: f.dy != null ? f.dy / 100 : null }, financialData: { returnOnEquity: f.roe != null ? f.roe / 100 : null } }] };
        }
        return null;
      })
    : brapiFetch(`/quote/${encodeURIComponent(ticker)}`, { fundamental: "true" }, 12000);
  request
    .catch(() => null)
    .then((json) => {
      const r = json?.results?.[0];
      const data = r
        ? {
            pl: num(r.priceEarnings),
            pvp: num(r.defaultKeyStatistics?.priceToBook),
            roe: num(r.financialData?.returnOnEquity) !== null ? r.financialData.returnOnEquity * 100 : null,
            dy: num(r.defaultKeyStatistics?.dividendYield) !== null ? r.defaultKeyStatistics.dividendYield * 100 : null
          }
        : null;
      realFundamentalsCache[ticker] = data ? { status: "ok", at: Date.now(), data } : { status: "failed", at: Date.now(), data: null };
      if (data) {
        const toSave = {};
        Object.entries(realFundamentalsCache).forEach(([t, v]) => {
          if (v.status === "ok") toSave[t] = { at: v.at, data: v.data };
        });
        safeLocalSet(REAL_FUND_CACHE_KEY, JSON.stringify(toSave));
      }
      if (state.selectedTickerDetail === ticker && document.getElementById("view-asset-detail")?.classList.contains("active")) {
        renderAssetDetailView();
      }
    });
  return realFundamentalsCache[ticker];
}

const assetHistoryCache = {};

const ASSET_HISTORY_RANGES = {
  "7D": { query: "range=1mo&interval=1d", slice: 7 },
  "30D": { query: "range=1mo&interval=1d" },
  "6M": { query: "range=6mo&interval=1d" },
  "1A": { query: "range=1y&interval=1d" },
  "5A": { query: "range=5y&interval=1wk" },
  "10A": { query: "range=10y&interval=1mo" }
};

const BRAPI_HISTORY_RANGES = {
  "7D": { range: "1mo", interval: "1d", slice: 7 },
  "30D": { range: "1mo", interval: "1d" },
  "6M": { range: "6mo", interval: "1d" },
  "1A": { range: "1y", interval: "1d" },
  "5A": { range: "5y", interval: "1wk" },
  "10A": { range: "10y", interval: "1mo" }
};

const fmtHistoryLabel = (tsSeconds) =>
  new Date(tsSeconds * 1000).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });

async function fetchRealAssetHistory(ticker, assetType, period, mode) {
  // Ativos da B3: brapi primeiro (funciona direto do navegador quando há token)
  const bcfg = BRAPI_HISTORY_RANGES[period];
  // brapi grátis só aceita até 3 meses: 6M/1A/5A/10A vão para o Yahoo (servidor de dados)
  if (canUseBrapi(assetType) && bcfg && BRAPI_FREE_RANGES.includes(bcfg.range)) {
    const data = await brapiFetch(`/quote/${encodeURIComponent(ticker)}`, { range: bcfg.range, interval: bcfg.interval });
    const hist = data?.results?.[0]?.historicalDataPrice;
    if (Array.isArray(hist)) {
      let points = hist
        .filter((h) => typeof h.close === "number" && h.close > 0)
        .map((h) => ({ ts: h.date, v: mode === "ajustada" && h.adjustedClose > 0 ? h.adjustedClose : h.close }))
        .sort((a, b) => a.ts - b.ts);
      if (bcfg.slice) points = points.slice(-bcfg.slice);
      if (points.length >= 2) {
        return { labels: points.map((p) => fmtHistoryLabel(p.ts)), series: points.map((p) => Number(p.v.toFixed(2))) };
      }
    }
  }

  const symbol = yahooSymbolFor(ticker, assetType);
  const cfg = ASSET_HISTORY_RANGES[period];
  if (!symbol || !cfg) return null;
  const result = await fetchYahooChart(symbol, cfg.query);
  if (!result) return null;

  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const adj = result.indicators?.adjclose?.[0]?.adjclose || [];
  const useAdj = mode === "ajustada" && adj.length === timestamps.length;

  let points = timestamps
    .map((ts, i) => ({ ts, v: useAdj ? adj[i] : closes[i] }))
    .filter((p) => typeof p.v === "number" && p.v > 0);
  if (cfg.slice) points = points.slice(-cfg.slice);
  if (points.length < 2) return null;

  return {
    labels: points.map((p) =>
      new Date(p.ts * 1000).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" })
    ),
    series: points.map((p) => Number(p.v.toFixed(2)))
  };
}

function buildSimulatedAssetHistory(ticker, currentPrice, periodPct) {
  const pointsCount = 28;
  const startPrice = currentPrice / Math.max(0.2, 1 + periodPct / 100);
  const modeFactor = state.detailQuoteMode === "padrao" ? 0.94 : 1;

  let seed = ticker.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0) + state.detailPeriod.length * 17;
  const pseudoRand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const series = [];
  const labels = [];
  const now = new Date();
  const daysSpan = { "7D": 7, "30D": 30, "6M": 180, "1A": 365, "5A": 1825, "10A": 3650 }[state.detailPeriod] || 365;

  for (let i = 0; i < pointsCount; i++) {
    const t = i / (pointsCount - 1);
    const trend = startPrice + (currentPrice - startPrice) * t;
    const wave = i === pointsCount - 1 ? 0 : (pseudoRand() - 0.48) * currentPrice * 0.12 * Math.sin(t * Math.PI);
    series.push(Number(Math.max(0.5, (trend + wave) * modeFactor).toFixed(2)));

    const d = new Date(now.getTime() - (1 - t) * daysSpan * 86400000);
    labels.push(d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }));
  }

  return { labels, series };
}

function drawAssetHistoryChart(labels, series, assetType) {
  const ctx = document.getElementById("chart-asset-history");
  if (!ctx || !window.Chart) return;

  // Reaproveita o gráfico existente (bem mais leve que destruir e recriar)
  const existing = state.charts.assetHist;
  if (existing) {
    existing.data.labels = labels;
    existing.data.datasets[0].data = series;
    existing.$assetType = assetType;
    existing.update("none");
    return;
  }

  state.charts.assetHist = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          data: series,
          borderColor: "#c49a45",
          backgroundColor: "rgba(196, 154, 69, 0.22)",
          borderWidth: 2,
          fill: true,
          tension: 0.25,
          pointRadius: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: {
          grid: { display: false },
          ticks: { maxTicksLimit: 4, font: { size: 10 }, color: "#9ca3af" }
        },
        y: {
          grid: { color: "#f3f4f6" },
          ticks: { maxTicksLimit: 5, font: { size: 10 }, color: "#9ca3af" }
        }
      }
    }
  });
}

function renderSummaryAndPositions() {
  ensureRealDividends(); // baixa em segundo plano os proventos reais que faltam (cache de 12h)
  const enriched = getEnrichedPositions();
  let totalInvested = 0;
  let totalCurrent = 0;
  let annualDividendsEst = 0;

  for (const pos of enriched) {
    totalInvested += pos.totalCost;
    totalCurrent += pos.currentTotal;
    annualDividendsEst += pos.estDividend;
  }

  const totalProfit = totalCurrent - totalInvested;
  const totalVarPct = totalInvested > 0 ? (totalProfit / totalInvested) * 100 : 0;

  // Proventos a receber: já garantidos (Data Com passou) e ainda não pagos. Entram no patrimônio
  // como fazem as corretoras; JSCP líquido do IR retido na fonte (17,5%).
  const receivedDivs = getReceivedDividends();
  const receivableTotal = receivedDivs.upcoming
    .filter((ev) => ev.confirmed)
    .reduce((acc, ev) => acc + ev.amountBRL * (/JSCP|JCP|juros sobre/i.test(ev.kind || "") ? 0.825 : 1), 0);
  const patrimonioTotal = totalCurrent + receivableTotal;

  document.getElementById("home-assets-count").textContent = `${enriched.length} ${enriched.length === 1 ? "ativo" : "ativos"}`;
  document.getElementById("home-total-value").textContent = fmtBRL(patrimonioTotal);
  const homeVarEl = document.getElementById("home-variation");
  homeVarEl.textContent = `${totalVarPct.toFixed(2).replace(".", ",")}% ${totalVarPct >= 0 ? "↗" : "↘"}`;
  homeVarEl.className = totalVarPct >= 0 ? "var-up" : "var-down";

  const fmtSignedBRL = (v) => {
    const num = Number(v || 0);
    if (Math.abs(num) < 0.005) return "R$ 0,00";
    return `${num > 0 ? "+ " : "- "}${fmtBRL(Math.abs(num))}`;
  };

  // Slide 1: Patrimônio total + Valor investido
  renderTesouroFixCard();
  document.getElementById("kpi-patrimonio").textContent = fmtBRL(patrimonioTotal);
  document.getElementById("kpi-aplicado").textContent = fmtBRL(totalInvested);
  const patProvEl = document.getElementById("kpi-patrimonio-prov");
  if (patProvEl) {
    patProvEl.style.display = receivableTotal < 0.005 ? "none" : "";
    patProvEl.innerHTML = `Inclui <span class="sensitive-val">${fmtBRL(receivableTotal)}</span> de proventos a receber`;
  }
  const patPillEl = document.getElementById("kpi-patrimonio-pill");
  if (patPillEl) {
    patPillEl.textContent = `${fmtPct(totalVarPct)} ${totalVarPct >= 0 ? "▲" : "▼"}`;
    patPillEl.className = `dark-var-pill ${totalVarPct >= 0 ? "up" : "down"}`;
  }

  // Slide 2: Lucro total + Ganho de Capital + Dividendos recebidos
  // Proventos realmente pagos (agenda × quantidade que você tinha na Data Com)
  const history = getPortfolioHistorySummary();
  const dividendsReceivedTotal = receivedDivs.total;
  // Ganho de capital = valorização das posições abertas (desde a compra) + resultado das vendas
  const capitalGain = totalProfit + history.realizedGain;
  const totalProfitWithDivs = capitalGain + dividendsReceivedTotal;
  const rentabilidadePct = history.totalBoughtCost > 0 ? (totalProfitWithDivs / history.totalBoughtCost) * 100 : 0;
  const lucroEl = document.getElementById("kpi-lucro");
  if (lucroEl) {
    lucroEl.textContent = fmtSignedBRL(totalProfitWithDivs);
    lucroEl.className = `dark-kpi-big sensitive-val ${totalProfitWithDivs >= 0 ? "green" : "red"}`;
  }
  const ganhoCapEl = document.getElementById("kpi-ganho-capital");
  if (ganhoCapEl) {
    ganhoCapEl.textContent = fmtSignedBRL(capitalGain);
    ganhoCapEl.style.color = capitalGain >= 0 ? "#ffffff" : "#ef4444";
  }
  const divRecEl = document.getElementById("kpi-dividendos-recebidos");
  if (divRecEl) {
    divRecEl.textContent = fmtBRL(dividendsReceivedTotal);
  }

  // Slide 3: Proventos recebidos (12M) + Total
  const prov12mEl = document.getElementById("kpi-proventos-12m");
  if (prov12mEl) {
    prov12mEl.textContent = fmtBRL(receivedDivs.last12m);
    // Carteira com menos de 1 ano: deixa claro que a contagem começa na primeira compra
    const prov12mLbl = document.getElementById("kpi-proventos-12m-label");
    if (prov12mLbl) {
      prov12mLbl.textContent = receivedDivs.sincePurchase
        ? `Recebidos desde ${fmtShortDateBR(receivedDivs.windowStart)}`
        : "Proventos recebidos (12M)";
    }
  }
  const provTotEl = document.getElementById("kpi-proventos-total");
  if (provTotEl) {
    provTotEl.textContent = fmtBRL(receivedDivs.total);
  }
  const provMedEl = document.getElementById("kpi-proventos-media");
  if (provMedEl) {
    provMedEl.textContent = fmtBRL(annualDividendsEst / 12);
  }

  // Slide 4: Variação + Rentabilidade
  const varEl = document.getElementById("kpi-variacao");
  if (varEl) {
    varEl.textContent = `${Math.abs(totalVarPct).toFixed(2).replace(".", ",")}%`;
    varEl.style.color = totalVarPct >= 0 ? "#ffffff" : "#ef4444";
  }
  const varBrlEl = document.getElementById("kpi-variacao-brl");
  if (varBrlEl) {
    varBrlEl.textContent = fmtSignedBRL(totalProfit);
  }
  const rentEl = document.getElementById("kpi-rentabilidade");
  if (rentEl) {
    // Rentabilidade desde a compra = lucro total (valorização + vendas + proventos) sobre tudo que já foi aplicado
    // (antes era uma fórmula sem sentido: variação dividida pelo número de ativos)
    rentEl.textContent = `${rentabilidadePct.toFixed(2).replace(".", ",")}% ${rentabilidadePct >= 0 ? "↗" : "↘"}`;
    rentEl.className = `dark-kpi-big ${rentabilidadePct >= 0 ? "green" : "red"}`;
  }

  renderCategoryCards(enriched, totalCurrent);

  const totalProvEl = document.getElementById("total-proventos");
  if (totalProvEl) totalProvEl.textContent = `${fmtBRL(annualDividendsEst)} / ano`;
  const provListEl = document.getElementById("proventos-list");
  if (provListEl) {
    const dividendPayers = enriched.filter((p) => p.estDividend > 0);
    // Proventos já pagos aparecem primeiro (antes a aba só mostrava estimativas)
    const receivedHtml = receivedDivs.items.length
      ? `<h3 class="section-subtitle" style="margin:4px 0 8px;">Recebidos</h3>` +
        [...receivedDivs.items]
          .sort((a, b) => b.dataPgto.localeCompare(a.dataPgto))
          .map(
            (ev) => `
              <div class="position-row">
                <div class="pos-left">
                  <strong>${escapeHtml(ev.ticker)}</strong>
                  <span>${escapeHtml(ev.kind)} • pago em ${fmtShortDateBR(ev.dataPgto)} • ${fmtCotas(ev.qty)}</span>
                </div>
                <div class="pos-right">
                  <strong class="var-up sensitive-val">${fmtBRL(ev.amountBRL)}</strong>
                  <span>${fmtPerShare(ev.amount, ev.currency)}/cota</span>
                </div>
              </div>`
          )
          .join("")
      : "";
    // Anunciados e ainda não pagos (só ativos que você já tinha, ou tem, na Data Com)
    const upcomingHtml = receivedDivs.upcoming.length
      ? `<h3 class="section-subtitle" style="margin:${receivedHtml ? "14px" : "4px"} 0 8px;">A receber</h3>` +
        [...receivedDivs.upcoming]
          .sort((a, b) => a.dataPgto.localeCompare(b.dataPgto))
          .map(
            (ev) => `
              <div class="position-row">
                <div class="pos-left">
                  <strong>${escapeHtml(ev.ticker)}</strong>
                  <span>${escapeHtml(ev.kind)} • paga em ${fmtShortDateBR(ev.dataPgto)} • ${fmtCotas(ev.qty)}${ev.confirmed ? "" : ` • Data Com ${fmtShortDateBR(ev.dataCom)}`}</span>
                </div>
                <div class="pos-right">
                  <strong class="sensitive-val">${fmtBRL(ev.amountBRL)}</strong>
                  <span>${fmtPerShare(ev.amount, ev.currency)}/cota</span>
                </div>
              </div>`
          )
          .join("")
      : "";
    const estimateTitle = receivedHtml || upcomingHtml ? `<h3 class="section-subtitle" style="margin:14px 0 8px;">Estimativa anual</h3>` : "";
    provListEl.innerHTML =
      receivedHtml +
      upcomingHtml +
      estimateTitle +
      (dividendPayers.length > 0
        ? dividendPayers
            .map(
              (p) => `
              <div class="position-row">
                <div class="pos-left">
                  <strong>${escapeHtml(p.ticker)}</strong>
                  <span>${realDividends.byTicker[p.ticker] ? "DY 12M" : "DY est."} ${p.dy.toFixed(1).replace(".", ",")}% a.a.</span>
                </div>
                <div class="pos-right">
                  <strong class="sensitive-val">${fmtBRL(p.estDividend)}/ano</strong>
                  <span class="var-up">~${fmtBRL(p.estDividend / 12)}/mês</span>
                </div>
              </div>`
            )
            .join("")
        : `<p class="empty-state">Nenhum provento estimado para os ativos atuais.</p>`);
  }

  const analiseEl = document.getElementById("analise-content");
  if (analiseEl) {
    if (enriched.length === 0) {
      analiseEl.innerHTML = `<p class="empty-state">Adicione ativos na carteira para visualizar a análise de risco, concentração e setores.</p>`;
    } else {
      const sortedByVal = [...enriched].sort((a, b) => b.currentTotal - a.currentTotal);
      const topAsset = sortedByVal[0];
      const topWeight = totalCurrent > 0 ? (topAsset.currentTotal / totalCurrent) * 100 : 0;
      const portfolioDy = totalCurrent > 0 ? (annualDividendsEst / totalCurrent) * 100 : 0;
      // Juro real pela equação de Fisher: (1 + CDI) / (1 + IPCA) - 1
      const realYieldVsIpca = ((1 + state.macro.cdi / 100) / (1 + state.macro.ipca / 100) - 1) * 100;
      const realYieldText = `${realYieldVsIpca >= 0 ? "+" : ""}${realYieldVsIpca.toFixed(2).replace(".", ",")}%`;

      analiseEl.innerHTML = `
        <div class="insight-card-item">
          <h4>Maior posição: ${escapeHtml(topAsset.ticker)} (${topWeight.toFixed(1).replace(".", ",")}%)</h4>
          <p>${topWeight > 35 ? "Atenção: concentração acima de 35% em um único ativo." : "Boa distribuição de peso entre os ativos da carteira."}</p>
        </div>
        <div class="insight-card-item">
          <h4>Dividend Yield Projetado da Carteira: ${portfolioDy.toFixed(2).replace(".", ",")}% a.a.</h4>
          <p>Renda passiva anual estimada em ${fmtBRL(annualDividendsEst)} (${fmtBRL(annualDividendsEst / 12)}/mês).</p>
        </div>
        <div class="insight-card-item">
          <h4>Cenário Macro Vigente (SELIC ${fmtRate(state.macro.selic)} | IPCA ${fmtRate(state.macro.ipca)})</h4>
          <p>Juro real implícito do CDI acima da inflação está em ${realYieldText} ao ano.</p>
        </div>
      `;
    }
  }

  renderMetasTab(enriched, totalCurrent);

  const lancListEl = document.getElementById("lancamentos-list");
  const txCount = state.transactions.length;
  document.getElementById("lancamentos-count").textContent = `${txCount} ${txCount === 1 ? "ordem" : "ordens"}`;
  if (txCount === 0) {
    lancListEl.innerHTML = `<p class="empty-state">Nenhuma ordem registrada.</p>`;
  } else {
    // Mais recentes primeiro, pela data da ordem (antes seguia a ordem aleatória do Firestore)
    lancListEl.innerHTML = getSortedTransactions("desc")
      .map((tx) => {
        const txType = tx.type || getAssetInfo(tx.ticker).type;
        const costsLabel = B3_TYPES.includes(txType) ? "Custos B3" : "Custos";
        return `
        <div class="lancamento-row">
          <div class="pos-left">
            <strong>${tx.op === "venda" ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg> Venda' : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="17" y1="7" x2="7" y2="17"></line><polyline points="17 17 7 17 7 7"></polyline></svg> Compra'} • ${escapeHtml(tx.ticker)}</strong>
            <span>${fmtShortDateBR(tx.date)} • ${fmtQty(tx.qty)} × ${fmtAssetPrice(tx.price, txType)} (${costsLabel}: ${fmtAssetPrice(tx.costs, txType)})${tx.localOnly && firebaseReady ? " • só neste aparelho" : ""}</span>
          </div>
          <button type="button" class="btn-dark-xs" data-delete-tx="${escapeHtml(tx.id)}">Excluir</button>
        </div>`;
      })
      .join("");
  }

  renderCharts(enriched, totalCurrent, totalInvested, totalVarPct, annualDividendsEst, {
    receivedDivs,
    rentabilidadePct,
    firstBuyDate: history.firstBuyDate
  });
  renderInsights(enriched, totalCurrent);
}

function renderMetasTab(enrichedPositions, totalCurrent) {
  const container = document.getElementById("metas-list");
  if (!container) return;

  const currentByType = {};
  for (const pos of enrichedPositions) {
    currentByType[pos.type] = (currentByType[pos.type] || 0) + pos.currentTotal;
  }

  const classes = Object.keys(DEFAULT_GOALS);
  container.innerHTML = classes
    .map((cls) => {
      const targetPct = Number(state.allocationGoals[cls] || 0);
      const actualVal = currentByType[cls] || 0;
      const actualPct = totalCurrent > 0 ? (actualVal / totalCurrent) * 100 : 0;
      return `
        <div class="meta-input-row">
          <div style="flex:1; min-width:0;">
            <span style="font-size:13px;">${CATEGORY_META[cls]?.label || cls}</span>
            <div class="muted-sub">Atual: ${actualPct.toFixed(1).replace(".", ",")}% (${fmtBRL(actualVal)}) • Meta: ${targetPct}%</div>
            <div class="progress-bar-bg">
              <div class="progress-bar-fill" style="width:${Math.min(100, actualPct)}%"></div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:4px;">
            <input type="number" class="meta-pct-input" data-meta-class="${cls}" min="0" max="100" value="${targetPct}" />
            <span class="muted-sub">%</span>
          </div>
        </div>
      `;
    })
    .join("");
}

window.__deleteTx = deleteTransactionById;

// Fechamento de cada mês por ativo (usado na Evolução do Patrimônio). Carregado sob demanda, em segundo plano.
const monthEndCloseCache = {};

async function loadMonthEndCloses(ticker, type, fromISO) {
  if (type === "Tesouro Direto") return null;
  const fromMs = new Date(`${fromISO}T00:00:00`).getTime();
  const ageDays = Math.ceil((Date.now() - fromMs) / 86400000) + 35;
  const toMonthMap = (bars) => {
    const out = {};
    bars
      .filter((b) => b.close > 0 && b.ts > 0)
      .sort((a, b) => a.ts - b.ts)
      .forEach((b) => {
        out[localISODate(new Date(b.ts * 1000)).slice(0, 7)] = b.close; // o último pregão do mês fica
      });
    return out;
  };

  if (type === "Criptomoedas") {
    try {
      const res = await fetchWithTimeout(`https://economia.awesomeapi.com.br/json/daily/${encodeURIComponent(ticker)}-BRL/${Math.min(ageDays, 3650)}`);
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) {
          const map = toMonthMap(rows.map((r) => ({ ts: Number(r.timestamp), close: parseFloat(r.bid) })));
          if (Object.keys(map).length) return map;
        }
      }
    } catch (e) {
      // segue para o Yahoo
    }
  }

  const interval = ageDays > 720 ? "1wk" : "1d";
  if (canUseBrapi(type) && ageDays <= 85) {
    const range = "3mo"; // brapi grátis só tem até 3 meses; períodos maiores vão para o Yahoo (servidor de dados)
    const data = await brapiFetch(`/quote/${encodeURIComponent(ticker)}`, { range, interval });
    const hist = data?.results?.[0]?.historicalDataPrice;
    if (Array.isArray(hist) && hist.length) {
      const map = toMonthMap(hist.map((h) => ({ ts: h.date, close: h.close })));
      if (Object.keys(map).length) return map;
    }
  }

  const symbol = yahooSymbolFor(ticker, type);
  if (!symbol) return null;
  const period1 = Math.floor(fromMs / 1000) - 86400 * 35;
  const result = await fetchYahooChart(symbol, `period1=${period1}&period2=${Math.floor(Date.now() / 1000)}&interval=${interval}`);
  if (!result) return null;
  const closes = result.indicators?.quote?.[0]?.close || [];
  const map = toMonthMap((result.timestamp || []).map((ts, i) => ({ ts, close: closes[i] })));
  return Object.keys(map).length ? map : null;
}

function requestMonthEndCloses(ticker, type, fromISO) {
  const entry = monthEndCloseCache[ticker];
  if (entry) {
    if (entry.status === "loading") return;
    if (entry.status === "ok" && entry.from <= fromISO) return;
    if (entry.status === "failed" && entry.from <= fromISO && Date.now() - entry.at < 30 * 60 * 1000) return;
  }
  monthEndCloseCache[ticker] = { status: "loading", from: fromISO, closes: entry?.closes || {} };
  loadMonthEndCloses(ticker, type, fromISO)
    .catch(() => null)
    .then((closes) => {
      if (closes) {
        monthEndCloseCache[ticker] = { status: "ok", from: fromISO, closes };
        scheduleRenderAll();
      } else {
        monthEndCloseCache[ticker] = { status: "failed", from: fromISO, at: Date.now(), closes: {} };
      }
    });
}

// Evolução mês a mês desde o mês da primeira compra: custo das posições abertas no fim de cada mês
// e o valor de mercado delas (fechamento do mês; sem histórico, o último preço negociado por você).
// Antes o "ganho" era uma curva inventada a partir do ganho atual, nunca mostrava queda e pulava meses.
function buildMonthlyEvolutionSeries(positions, periodKey, typeFilter) {
  const matchType = (type) => typeFilter === "TODOS" || type === typeFilter;
  const filteredPos = positions.filter((p) => matchType(p.type));
  const filteredTxs = getSortedTransactions("asc").filter(
    (tx) => tx.ticker && tx.date && matchType(tx.type || getAssetInfo(tx.ticker).type)
  );

  const currentCost = filteredPos.reduce((acc, p) => acc + p.totalCost, 0);
  const currentVal = filteredPos.reduce((acc, p) => acc + p.currentTotal, 0);
  const currentYm = localISODate().slice(0, 7);
  const toLabel = (ym) => `${ym.slice(5, 7)}/${ym.slice(0, 4)}`;

  if (filteredTxs.length === 0) {
    return { labels: [toLabel(currentYm)], cost: [Number(currentCost.toFixed(2))], value: [Number(currentVal.toFixed(2))] };
  }

  // Meses contínuos do mês da primeira compra até hoje
  let allMonths = [];
  let [y, m] = filteredTxs[0].date.slice(0, 7).split("-").map(Number);
  for (let guard = 0; guard < 600; guard++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym > currentYm) break;
    allMonths.push(ym);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  if (periodKey === "6m") allMonths = allMonths.slice(-6);
  else if (periodKey === "12m") allMonths = allMonths.slice(-12);
  else if (periodKey === "ano") allMonths = allMonths.filter((ym) => ym.startsWith(currentYm.slice(0, 4)));
  if (!allMonths.length) allMonths = [currentYm];

  // Pede o histórico de fechamentos de cada ativo (em segundo plano; o gráfico se atualiza ao chegar)
  const firstDateByTicker = {};
  const txPricesByTicker = {};
  for (const tx of filteredTxs) {
    const t = String(tx.ticker).toUpperCase();
    if (!firstDateByTicker[t]) firstDateByTicker[t] = { date: tx.date, type: tx.type || getAssetInfo(t).type };
    (txPricesByTicker[t] = txPricesByTicker[t] || []).push({ date: tx.date, price: Number(tx.price) || 0 });
  }
  if (allMonths.some((ym) => ym !== currentYm)) {
    Object.entries(firstDateByTicker).forEach(([t, info]) => requestMonthEndCloses(t, info.type, info.date));
  }

  const priceAtMonthEnd = (ticker, ym) => {
    const close = monthEndCloseCache[ticker]?.closes?.[ym];
    if (close > 0) return close;
    let last = 0;
    for (const row of txPricesByTicker[ticker] || []) {
      if (row.date.slice(0, 7) <= ym && row.price > 0) last = row.price;
    }
    return last;
  };

  const labels = [];
  const costArr = [];
  const valueArr = [];
  allMonths.forEach((ym) => {
    labels.push(toLabel(ym));
    if (ym === currentYm) {
      costArr.push(Number(currentCost.toFixed(2)));
      valueArr.push(Number(currentVal.toFixed(2)));
      return;
    }
    const open = getConsolidatedPositions(`${ym}-31`).filter((p) => matchType(p.type));
    let cost = 0;
    let value = 0;
    for (const p of open) {
      cost += p.totalCost;
      const fx = isUsdType(p.type) ? state.dollar.price : 1;
      const px = priceAtMonthEnd(p.ticker, ym);
      value += px > 0 ? p.qty * px * fx : p.totalCost;
    }
    costArr.push(Number(cost.toFixed(2)));
    valueArr.push(Number(value.toFixed(2)));
  });

  return { labels, cost: costArr, value: valueArr };
}

function updateDonutCallout(labels, values, totalSum, index) {
  const box = document.getElementById("donut-floating-callout");
  if (!box) return;
  if (!labels.length || totalSum <= 0) {
    box.classList.add("hidden");
    return;
  }
  const safeIdx = Math.min(Math.max(0, index), labels.length - 1);
  const val = values[safeIdx] || 0;
  const pct = totalSum > 0 ? (val / totalSum) * 100 : 0;

  document.getElementById("donut-callout-title").textContent = labels[safeIdx];
  document.getElementById("donut-callout-pct").textContent = `${pct.toFixed(2).replace(".", ",")}%`;
  document.getElementById("donut-callout-val").textContent = fmtBRL(val);
  box.classList.remove("hidden");
}

// Cria o gráfico na primeira vez e depois só atualiza os dados (destruir e recriar 5 gráficos
// a cada snapshot/cotação deixava o app pesado, principalmente no celular)
function upsertChart(key, canvas, config) {
  const existing = state.charts[key];
  if (existing && existing.canvas === canvas && existing.config.type === config.type) {
    existing.data.labels = config.data.labels;
    config.data.datasets.forEach((ds, i) => {
      if (existing.data.datasets[i]) Object.assign(existing.data.datasets[i], ds);
      else existing.data.datasets.push(ds);
    });
    existing.data.datasets.length = config.data.datasets.length;
    existing.options = config.options;
    existing.update("none");
    return existing;
  }
  if (existing) existing.destroy();
  state.charts[key] = new Chart(canvas, config);
  return state.charts[key];
}

// Gráficos criados com a aba escondida nascem com largura 0: ao exibir a aba/tela, recalcula o tamanho
function resizeVisibleCharts() {
  setTimeout(() => {
    Object.values(state.charts).forEach((chart) => {
      if (chart?.canvas && chart.canvas.offsetParent !== null) chart.resize();
    });
  }, 30);
}

function renderCharts(positions, totalCurrent, totalInvested, totalVarPct, annualDividendsEst, extra = {}) {
  const ctxEvo = document.getElementById("chart-resumo-evolucao");
  if (ctxEvo && window.Chart) {
    const evoData = buildMonthlyEvolutionSeries(positions, state.evoPeriod, state.evoTypeFilter);
    // Barra = valor investido; em cima, o ganho (verde claro) ou a perda (vermelho claro) daquele mês
    const baseArr = evoData.cost.map((c, i) => Math.min(c, evoData.value[i]));
    const gainArr = evoData.cost.map((c, i) => Number(Math.max(0, evoData.value[i] - c).toFixed(2)));
    const lossArr = evoData.cost.map((c, i) => Number(Math.max(0, c - evoData.value[i]).toFixed(2)));

    upsertChart("resumoEvo", ctxEvo, {
      type: "bar",
      data: {
        labels: evoData.labels,
        datasets: [
          {
            label: "Valor investido",
            data: baseArr,
            backgroundColor: "#22b07d",
            borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: false,
            barThickness: 26,
            maxBarThickness: 32
          },
          {
            label: "Ganho de Capital",
            data: gainArr,
            backgroundColor: "#86efac",
            borderRadius: { topLeft: 5, topRight: 5, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: false,
            barThickness: 26,
            maxBarThickness: 32
          },
          {
            label: "Perda de Capital",
            data: lossArr,
            backgroundColor: "rgba(220, 38, 38, 0.35)",
            borderRadius: { topLeft: 5, topRight: 5, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: false,
            barThickness: 26,
            maxBarThickness: 32
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            filter: (item) => item.datasetIndex === 0 || item.parsed.y > 0,
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                if (ctx.datasetIndex === 0) return `Valor investido: ${fmtBRL(evoData.cost[i])}`;
                if (ctx.datasetIndex === 1) return `Ganho de Capital: + ${fmtBRL(ctx.parsed.y)}`;
                return `Perda de Capital: - ${fmtBRL(ctx.parsed.y)}`;
              },
              footer: (items) => (items.length ? `Patrimônio: ${fmtBRL(evoData.value[items[0].dataIndex])}` : "")
            }
          }
        },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: "#111827",
              font: { size: 12, family: "Inter" }
            }
          },
          y: {
            stacked: true,
            beginAtZero: true,
            border: { display: false },
            grid: {
              color: "#eef1f5"
            },
            ticks: {
              maxTicksLimit: 5,
              color: "#111827",
              font: { size: 12, family: "Inter" },
              callback: (val) => {
                if (val === 0) return "0";
                if (val >= 1000) return `${Math.round(val / 1000)}K`;
                return val;
              }
            }
          }
        }
      }
    });
  }

  const donutPalette = ["#2b90d9", "#25b7e8", "#5ce1e6", "#86efac", "#60a5fa", "#34d399", "#38bdf8", "#a7f3d0"];
  const groupedDonut = {};

  if (state.donutTypeFilter === "TODOS") {
    for (const pos of positions) {
      const label = CATEGORY_META[pos.type]?.label || pos.type;
      groupedDonut[label] = (groupedDonut[label] || 0) + pos.currentTotal;
    }
  } else {
    for (const pos of positions) {
      if (pos.type === state.donutTypeFilter) {
        groupedDonut[pos.ticker] = (groupedDonut[pos.ticker] || 0) + pos.currentTotal;
      }
    }
  }

  const sortedEntries = Object.entries(groupedDonut).sort((a, b) => b[1] - a[1]);
  const donutLabels = sortedEntries.map((e) => e[0]);
  const donutValues = sortedEntries.map((e) => Number(e[1].toFixed(2)));
  const donutSum = donutValues.reduce((a, b) => a + b, 0);

  const ctxAloc = document.getElementById("chart-alocacao");
  if (ctxAloc && window.Chart) {
    const hasData = donutValues.length > 0 && donutSum > 0;

    upsertChart("aloc", ctxAloc, {
      type: "doughnut",
      data: {
        labels: hasData ? donutLabels : ["Sem ativos"],
        datasets: [
          {
            data: hasData ? donutValues : [1],
            backgroundColor: hasData ? donutLabels.map((_, i) => donutPalette[i % donutPalette.length]) : ["#e5e7eb"],
            borderWidth: 0,
            hoverOffset: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "60%",
        onClick: (_, elements) => {
          if (elements && elements.length > 0 && hasData) {
            state.donutSelectedIndex = elements[0].index;
            updateDonutCallout(donutLabels, donutValues, donutSum, state.donutSelectedIndex);
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false
          }
        }
      }
    });

    updateDonutCallout(donutLabels, donutValues, donutSum, state.donutSelectedIndex);

    const customLegendEl = document.getElementById("donut-custom-legend");
    if (customLegendEl) {
      if (!hasData) {
        customLegendEl.innerHTML = `<p class="empty-state" style="padding:8px 0;">Nenhum ativo encontrado para este filtro.</p>`;
      } else {
        customLegendEl.innerHTML = donutLabels
          .map((lbl, idx) => {
            const val = donutValues[idx];
            const pct = donutSum > 0 ? (val / donutSum) * 100 : 0;
            const color = donutPalette[idx % donutPalette.length];
            return `
              <div class="donut-legend-row" data-donut-idx="${idx}">
                <div class="donut-legend-left">
                  <span class="donut-legend-swatch" style="background:${color}"></span>
                  <span class="donut-legend-name">${escapeHtml(lbl)}</span>
                </div>
                <span class="donut-legend-pct">${pct.toFixed(2).replace(".", ",")}%</span>
              </div>
            `;
          })
          .join("");

        customLegendEl.querySelectorAll("[data-donut-idx]").forEach((row) => {
          row.addEventListener("click", () => {
            state.donutSelectedIndex = Number(row.getAttribute("data-donut-idx")) || 0;
            updateDonutCallout(donutLabels, donutValues, donutSum, state.donutSelectedIndex);
          });
        });
      }
    }
  }

  const ctxPat = document.getElementById("chart-patrimonio");
  if (ctxPat && window.Chart) {
    upsertChart("pat", ctxPat, {
      type: "bar",
      data: {
        labels: ["Valor Aplicado", "Patrimônio Atual"],
        datasets: [
          {
            label: "R$",
            data: [totalInvested, totalCurrent],
            backgroundColor: ["#9ca3af", "#16a34a"],
            borderRadius: 8
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } }
      }
    });
  }

  // Proventos mês a mês: 12 meses a partir do mês da primeira compra (ou os últimos 12 meses).
  // Meses passados = o que foi pago de verdade; mês atual e futuros = anunciados ou estimativa pelo DY.
  // Antes eram 12 barras iguais de estimativa (jan–dez), sem olhar quando você comprou.
  const ctxProv = document.getElementById("chart-proventos");
  if (ctxProv && window.Chart) {
    const receivedDivs = extra.receivedDivs || getReceivedDividends();
    const currentYm = localISODate().slice(0, 7);
    const shiftYm = (ym, delta) => {
      const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + delta, 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    };
    const firstYm = extra.firstBuyDate ? extra.firstBuyDate.slice(0, 7) : currentYm;
    const startYm = firstYm > shiftYm(currentYm, -11) ? firstYm : shiftYm(currentYm, -11);
    const monthNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const monthlyEst = annualDividendsEst / 12;
    const labels = [];
    const paid = [];
    const expected = [];
    for (let i = 0; i < 12; i++) {
      const ym = shiftYm(startYm, i);
      labels.push(`${monthNames[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}`);
      const paidSum = receivedDivs.items.filter((ev) => ev.dataPgto.slice(0, 7) === ym).reduce((a, ev) => a + ev.amountBRL, 0);
      const announced = receivedDivs.upcoming.filter((ev) => ev.dataPgto.slice(0, 7) === ym).reduce((a, ev) => a + ev.amountBRL, 0);
      paid.push(Number(paidSum.toFixed(2)));
      const future = ym > currentYm ? (announced > 0 ? announced : monthlyEst) : ym === currentYm ? announced : 0;
      expected.push(Number(future.toFixed(2)));
    }
    upsertChart("prov", ctxProv, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Recebido", data: paid, backgroundColor: "#16a34a", borderRadius: 6 },
          { label: "Previsto", data: expected, backgroundColor: "#86efac", borderRadius: 6 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            filter: (item) => item.parsed.y > 0,
            callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtBRL(ctx.parsed.y)}` }
          }
        },
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true } }
      }
    });
  }

  // Rentabilidade desde a compra x CDI e IPCA acumulados no mesmo período (proporcional à data de cada aporte).
  // Antes comparava a carteira com CDI/IPCA de 12 meses cheios, mesmo com 1 mês de carteira.
  const ctxRent = document.getElementById("chart-rentabilidade");
  if (ctxRent && window.Chart) {
    const carteiraPct = Number((extra.rentabilidadePct ?? totalVarPct).toFixed(2));
    const cdiPeriod = Number(getBenchmarkSincePurchases(state.macro.cdi).toFixed(2));
    const ipcaPeriod = Number(getBenchmarkSincePurchases(state.macro.ipca).toFixed(2));
    upsertChart("rent", ctxRent, {
      type: "bar",
      data: {
        labels: ["Minha Carteira", "CDI no período", "IPCA no período"],
        datasets: [
          {
            label: "%",
            data: [carteiraPct, cdiPeriod, ipcaPeriod],
            backgroundColor: ["#181a20", "#16a34a", "#f59e0b"],
            borderRadius: 8
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => fmtPct(ctx.parsed.y) } }
        }
      }
    });
    const caption = document.getElementById("rent-period-caption");
    if (caption) {
      if (extra.firstBuyDate) {
        const days = Math.max(0, Math.round((new Date(`${localISODate()}T00:00:00`) - new Date(`${extra.firstBuyDate}T00:00:00`)) / 86400000));
        caption.textContent = `Desde a primeira compra em ${fmtShortDateBR(extra.firstBuyDate)} (${days} ${days === 1 ? "dia" : "dias"}). CDI e IPCA proporcionais ao tempo de cada aporte. A carteira inclui valorização, vendas e proventos recebidos.`;
      } else {
        caption.textContent = "Adicione lançamentos para comparar sua rentabilidade com CDI e IPCA no mesmo período.";
      }
    }
  }
}

function renderInsights(positions, totalCurrent) {
  const container = document.getElementById("insights-cards-container");
  if (!container) return;

  if (positions.length === 0) {
    container.innerHTML = `
      <div class="insight-card-item">
        <h4>Carteira pronta para os primeiros aportes</h4>
        <p>Adicione seus ativos no botão +. O sistema preencherá automaticamente o fechamento da data informada e calculará a taxa padrão B3 (0,03%).</p>
      </div>`;
    return;
  }

  const cards = positions.map((pos) => {
    const weight = totalCurrent > 0 ? (pos.currentTotal / totalCurrent) * 100 : 0;
    return `
      <div class="insight-card-item">
        <h4>${escapeHtml(pos.ticker)} representa ${weight.toFixed(1).replace(".", ",")}% da carteira</h4>
        <p>${weight > 35 ? "Concentração elevada neste papel. Avalie diversificar os próximos aportes." : "Participação equilibrada dentro da carteira ativa."}</p>
      </div>`;
  });
  container.innerHTML = cards.join("");
}

const NEWS_SOURCES_CONFIG = [
  {
    key: "G1",
    label: "G1",
    badgeClass: "badge-src-g1",
    rssUrl: "https://g1.globo.com/rss/g1/economia/",
    portalUrl: "https://g1.globo.com/economia/"
  },
  {
    key: "VALOR",
    label: "Valor Money",
    badgeClass: "badge-src-valor",
    rssUrl: "https://valorinveste.globo.com/rss/valorinveste/",
    portalUrl: "https://valor.globo.com/financas/"
  },
  {
    key: "INFOMONEY",
    label: "InfoMoney",
    badgeClass: "badge-src-infomoney",
    // O feed de /mercados/ passou a vir vazio; o geral funciona e é filtrado pelas seções de investimento
    rssUrl: "https://www.infomoney.com.br/feed/",
    portalUrl: "https://www.infomoney.com.br/mercados/",
    linkFilter: /infomoney\.com\.br\/(mercados|onde-investir|economia|negocios|business|minhas-financas|guias)\//
  },
  {
    key: "CNN",
    label: "CNN Brasil",
    badgeClass: "badge-src-cnn",
    // O feed de economia da CNN deixou de existir (erro 422); usa o geral filtrado pela seção Money
    rssUrl: "https://www.cnnbrasil.com.br/feed/",
    portalUrl: "https://www.cnnbrasil.com.br/economia/",
    linkFilter: /cnnbrasil\.com\.br\/economia\/(money|macroeconomia|mercado|negocios)\//
  }
];

const FALLBACK_CURATED_NEWS = [
  {
    sourceKey: "G1",
    sourceLabel: "G1",
    badgeClass: "badge-src-g1",
    title: "Economia brasileira e decisões do Copom seguem no radar dos investidores na B3",
    summary: "Acompanhe as projeções de juros, inflação e indicadores econômicos no portal G1 Economia.",
    pubDate: new Date().toISOString(),
    timeAgo: "Agora",
    link: "https://g1.globo.com/economia/"
  },
  {
    sourceKey: "VALOR",
    sourceLabel: "Valor Money",
    badgeClass: "badge-src-valor",
    title: "Selic em patamar elevado mantém títulos IPCA+ e fundos de papel em destaque na alocação",
    summary: "Confira análises de mercado financeiro, câmbio e investimentos no Valor Econômico.",
    pubDate: new Date(Date.now() - 3600000).toISOString(),
    timeAgo: "1h atrás",
    link: "https://valor.globo.com/financas/"
  },
  {
    sourceKey: "INFOMONEY",
    sourceLabel: "InfoMoney",
    badgeClass: "badge-src-infomoney",
    title: "Dividendos na B3: elétricas, seguradoras e bancos lideram projeções de distribuição",
    summary: "Veja as cotações do Ibovespa, agenda de proventos e recomendações de ações no InfoMoney.",
    pubDate: new Date(Date.now() - 7200000).toISOString(),
    timeAgo: "2h atrás",
    link: "https://www.infomoney.com.br/mercados/"
  },
  {
    sourceKey: "CNN",
    sourceLabel: "CNN Brasil",
    badgeClass: "badge-src-cnn",
    title: "Câmbio e mercado internacional: acompanhe os fatores que movimentam o dólar hoje",
    summary: "Cobertura completa sobre bolsa de valores, negócios e economia global na CNN Brasil.",
    pubDate: new Date(Date.now() - 10800000).toISOString(),
    timeAgo: "3h atrás",
    link: "https://www.cnnbrasil.com.br/economia/"
  }
];

// A rss2json entrega "AAAA-MM-DD HH:MM:SS" em UTC. Antes era lido como horário local: as notícias
// ficavam 3h "no futuro" (apareciam como "há 1 min") e a ordenação misturava as fontes.
function parseRssDate(dateStr) {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) ? new Date(`${s.replace(" ", "T")}Z`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatNewsTimeAgo(dateStr) {
  if (!dateStr) return "Hoje";
  const parsed = parseRssDate(dateStr);
  if (!parsed) return "Hoje";
  const diffMin = Math.max(1, Math.floor((Date.now() - parsed.getTime()) / 60000));
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `há ${diffHrs}h`;
  return parsed.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

// Só permite links http/https vindos dos feeds (bloqueia "javascript:" e afins)
function safeExternalUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "#";
  } catch (e) {
    return "#";
  }
}

function stripHtmlTags(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#8217;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function renderNewsListsUI() {
  const homeContainer = document.getElementById("economy-news-list");
  const fullContainer = document.getElementById("menu-news-list");

  const items = state.newsItems.length > 0 ? state.newsItems : FALLBACK_CURATED_NEWS;

  if (homeContainer) {
    homeContainer.innerHTML = items
      .slice(0, 4)
      .map(
        (n) => `
        <a href="${escapeHtml(safeExternalUrl(n.link))}" target="_blank" rel="noopener noreferrer" class="news-item-link">
          <div class="news-item-top">
            <span class="news-source-pill ${n.badgeClass}">${escapeHtml(n.sourceLabel)}</span>
            <span class="news-time-label">${escapeHtml(n.timeAgo)}</span>
            <span class="news-ext-arrow">↗</span>
          </div>
          <h4>${escapeHtml(n.title)}</h4>
        </a>`
      )
      .join("");
  }

  if (fullContainer) {
    const activeFilter = state.newsSourceFilter || "TODAS";
    const filtered =
      activeFilter === "TODAS"
        ? items
        : items.filter((n) => n.sourceKey === activeFilter);

    if (filtered.length === 0) {
      fullContainer.innerHTML = `<div class="card"><p class="empty-state">Nenhuma matéria carregada para esta fonte no momento.</p></div>`;
      return;
    }

    fullContainer.innerHTML = filtered
      .map(
        (n) => `
        <a href="${escapeHtml(safeExternalUrl(n.link))}" target="_blank" rel="noopener noreferrer" class="news-full-card">
          <div class="news-item-top">
            <span class="news-source-pill ${n.badgeClass}">${escapeHtml(n.sourceLabel)}</span>
            <span class="news-time-label">${escapeHtml(n.timeAgo)}</span>
            <span class="news-open-source-tag">Ler na fonte ↗</span>
          </div>
          <h4 class="news-full-title">${escapeHtml(n.title)}</h4>
          ${n.summary ? `<p class="news-full-summary">${escapeHtml(n.summary)}</p>` : ""}
        </a>`
      )
      .join("");
  }
}

async function fetchSingleSourceRss(srcCfg) {
  try {
    const endpoint = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(srcCfg.rssUrl)}`;
    const res = await fetchWithTimeout(endpoint, {}, 8000);
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data?.items)) return [];

    // Feeds gerais (CNN, InfoMoney) trazem esporte/loteria: fica só o que for de economia/investimentos
    const items = srcCfg.linkFilter ? data.items.filter((item) => srcCfg.linkFilter.test(item.link || "")) : data.items;
    return items.slice(0, 6).map((item) => {
      const cleanTitle = stripHtmlTags(item.title);
      const cleanDesc = stripHtmlTags(item.description || item.content || "").slice(0, 145);
      const validLink = item.link && item.link.startsWith("http") ? item.link : srcCfg.portalUrl;
      return {
        sourceKey: srcCfg.key,
        sourceLabel: srcCfg.label,
        badgeClass: srcCfg.badgeClass,
        title: cleanTitle,
        summary: cleanDesc ? `${cleanDesc}...` : "",
        pubDate: item.pubDate || "",
        timestamp: parseRssDate(item.pubDate)?.getTime() || 0,
        timeAgo: formatNewsTimeAgo(item.pubDate),
        link: validLink
      };
    });
  } catch (e) {
    return [];
  }
}

async function renderNewsAndSearch(showFeedback = false) {
  const refreshBtn = document.getElementById("btn-refresh-news");
  if (refreshBtn) refreshBtn.classList.add("spinning");

  if (state.newsItems.length === 0) {
    state.newsItems = [...FALLBACK_CURATED_NEWS];
    renderNewsListsUI();
  }

  try {
    const results = await Promise.all(NEWS_SOURCES_CONFIG.map((cfg) => fetchSingleSourceRss(cfg)));
    const perSource = results.filter((arr) => arr.length > 0);

    if (perSource.length > 0) {
      // Intercala as fontes (G1, Valor Money, InfoMoney, CNN Brasil) para exibir variedade imediata
      const interleaved = [];
      const maxLen = Math.max(...perSource.map((arr) => arr.length));
      for (let i = 0; i < maxLen; i++) {
        for (const group of perSource) {
          if (group[i]) interleaved.push(group[i]);
        }
      }

      // Garante que fontes sem retorno RSS ainda tenham card de acesso rápido ao final
      const loadedKeys = new Set(interleaved.map((item) => item.sourceKey));
      for (const fb of FALLBACK_CURATED_NEWS) {
        if (!loadedKeys.has(fb.sourceKey)) {
          interleaved.push(fb);
        }
      }

      state.newsItems = interleaved;
      renderNewsListsUI();
    }
  } catch (e) {
    console.warn("Usando feed curado de notícias:", e);
  }

  if (refreshBtn) refreshBtn.classList.remove("spinning");
  if (showFeedback) showToast("Últimas notícias atualizadas!");
  renderSearchResults("");
}

function renderSearchResults(query) {
  const container = document.getElementById("global-search-results");
  if (!container) return;
  const q = query.trim().toUpperCase();
  // Sem texto: o catálogo; com texto: catálogo + todos os ativos da B3
  const filtered = q ? searchAssets(q, { limit: 40 }) : ASSET_CATALOG.filter((a) => !a.tesouroInactive);
  if (q && !b3List.items.length) {
    ensureB3TickerList().then((ok) => {
      const inp = document.getElementById("global-search-input");
      if (ok && inp && inp.value.trim().toUpperCase() === q) renderSearchResults(inp.value);
    });
  }
  if (filtered.length === 0) {
    container.innerHTML = `<p class="empty-state">Nenhum ativo encontrado para "${escapeHtml(query.trim())}".</p>`;
    return;
  }
  container.innerHTML = filtered
    .map((a) => {
      const quote = getCurrentQuote(a.ticker);
      return `
      <div class="position-row" style="cursor:pointer;" data-search-ticker="${escapeHtml(a.ticker)}">
        <div class="pos-left">
          <strong>${escapeHtml(a.ticker)}</strong>
          <span>${escapeHtml(a.name)} • ${escapeHtml(a.type)}</span>
        </div>
        <div class="pos-right">
          ${
            quote.price > 0
              ? `<strong>${fmtAssetPrice(quote.price, a.type)}</strong>
          <span class="${quote.changePct >= 0 ? "var-up" : "var-down"}">${fmtPct(quote.changePct)}</span>`
              : `<span class="muted-sub">Ver cotação</span>`
          }
        </div>
      </div>`;
    })
    .join("");

  container.querySelectorAll("[data-search-ticker]").forEach((row) => {
    row.addEventListener("click", () => {
      openAssetDetailView(row.getAttribute("data-search-ticker"), "busca");
    });
  });
}

/* =========================================================
   FERRAMENTA COMPLETA DE RANKINGS (HUB + TABELAS FUNDAMENTALISTAS)
   ========================================================= */
// Moeda dos valores em bilhões: valor de mercado na moeda da cotação; balanço na moeda do balanço
const rankCur = (a, field) => {
  const cur = field === "marketCapB" ? a.quoteCurrency : a.finCurrency;
  if (cur) return cur === "USD" ? "US$" : "R$";
  return isUsdType(a.type) ? "US$" : "R$";
};
const fmtBillions = (a, field) => (a[field] != null ? `${rankCur(a, field)} ${a[field].toFixed(2).replace(".", ",")} B` : "—");
const fmtRankPct = (v) => (typeof v === "number" && Number.isFinite(v) ? fmtPct(v) : "—");
const fmtTdRate = (v) => (typeof v === "number" && v > 0 ? `${v.toFixed(2).replace(".", ",")} %` : "—");

const RANKING_COLUMNS_DEF = {
  marketCapB: { label: "Valor de Mercado", infoKey: "marketCapB", fmt: (a) => fmtBillions(a, "marketCapB") },
  pl:         { label: "P/L", infoKey: "pl", fmt: (a) => a.pl != null ? a.pl.toFixed(2).replace(".", ",") : "—" },
  pvp:        { label: "P/VP", infoKey: "pvp", fmt: (a) => a.pvp != null ? a.pvp.toFixed(2).replace(".", ",") : "—" },
  dy:         { label: "Dividend Yield", infoKey: "dy", fmt: (a) => `${(a.dy || 0).toFixed(2).replace(".", ",")} %` },
  price:      { label: "Preço Atual", infoKey: "cotacao", fmt: (a) => fmtAssetPrice(a.price, a.type) },
  netMargin:  { label: "Margem Líquida", infoKey: "netMargin", fmt: (a) => a.netMargin != null ? `${a.netMargin.toFixed(2).replace(".", ",")} %` : "—" },
  sector:     { label: "Setor", fmt: (a) => a.sector || "—" },
  roe:        { label: "ROE", infoKey: "roe", fmt: (a) => a.roe != null ? `${a.roe.toFixed(2).replace(".", ",")} %` : "—" },
  revenueB:   { label: "Receita Líq. (12M)", infoKey: "revenueB", fmt: (a) => fmtBillions(a, "revenueB") },
  netProfitB: { label: "Lucro Líq. (12M)", infoKey: "netProfitB", fmt: (a) => fmtBillions(a, "netProfitB") },
  cashB:      { label: "Caixa Disponível", infoKey: "cashB", fmt: (a) => fmtBillions(a, "cashB") },
  grahamPrice:{ label: "Preço Justo (Graham)", infoKey: "grahamPrice", fmt: (a) => a.grahamPrice > 0 ? fmtAssetPrice(a.grahamPrice, a.type) : "—" },
  grahamUpside:{ label: "Desconto Graham", infoKey: "grahamUpside", fmt: (a) => a.grahamUpside != null ? `${a.grahamUpside >= 0 ? "+" : ""}${a.grahamUpside.toFixed(1).replace(".", ",")} %` : "—" },
  bazinPrice: { label: "Preço Teto (Bazin 6%)", infoKey: "bazinPrice", fmt: (a) => a.bazinPrice > 0 ? fmtAssetPrice(a.bazinPrice, a.type) : "—" },
  bazinUpside:{ label: "Margem Bazin", infoKey: "bazinUpside", fmt: (a) => a.bazinUpside != null ? `${a.bazinUpside >= 0 ? "+" : ""}${a.bazinUpside.toFixed(1).replace(".", ",")} %` : "—" },
  bhScore:    { label: "Score Buy & Hold", infoKey: "bhScore", fmt: (a) => `${a.bhScore}/100` },
  change24h:  { label: "Variação 24h", fmt: (a) => fmtPct(a.changePct) },
  ret1M:      { label: "Variação 30 dias", fmt: (a) => fmtRankPct(a.ret1M) },
  ret1A:      { label: "Variação 12 meses", infoKey: "var12m", fmt: (a) => fmtRankPct(a.ret1A) },
  profitGrowth5y: { label: "Cresc. Lucro (a.a.)", infoKey: "profitGrowth5y", fmt: (a) => a.profitGrowth5y != null ? `${a.profitGrowth5y.toFixed(2).replace(".", ",")} %` : "—" },
  revGrowth5y:    { label: "Cresc. Receita (a.a.)", infoKey: "revGrowth5y", fmt: (a) => a.revGrowth5y != null ? `${a.revGrowth5y.toFixed(2).replace(".", ",")} %` : "—" },
  // Tesouro Direto (preços e taxas oficiais do dia)
  taxaCompra: { label: "Taxa de Compra", fmt: (a) => fmtTdRate(a.taxaCompra) },
  taxaVenda:  { label: "Taxa de Resgate", fmt: (a) => fmtTdRate(a.taxaVenda) },
  puCompra:   { label: "Preço de Compra", fmt: (a) => (a.puCompra > 0 ? fmtBRL(a.puCompra) : "—") },
  puVenda:    { label: "Preço de Resgate", fmt: (a) => (a.puVenda > 0 ? fmtBRL(a.puVenda) : "—") },
  vencimentoTs: { label: "Vencimento", fmt: (a) => (a.vencimento ? a.vencimento.split("-").reverse().join("/") : "—") }
};
// Colunas que só fazem sentido para o Tesouro (escondidas no seletor das outras classes) e vice-versa
const TESOURO_RANK_COLS = ["taxaCompra", "taxaVenda", "puCompra", "puVenda", "vencimentoTs", "sector", "change24h"];

const RANKING_CATEGORIES_BY_CLASS = {
  acoes: [
    {
      key: "nunca-prejuizo",
      title: "Nunca Tiveram Prejuízo",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="7" width="18" height="13" rx="2"></rect><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
      subtitle: "Empresas lucrativas de forma consistente ordenadas por Valor de Mercado",
      filter: (a) => a.type === "Ações" && a.neverLostMoney,
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "pl", "pvp", "dy", "price", "netMargin", "sector"]
    },
    {
      key: "maior-capitalizacao",
      title: "Maior Capitalização",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="7" r="3"></circle><circle cx="6" cy="17" r="3"></circle><circle cx="18" cy="17" r="3"></circle></svg>`,
      subtitle: "Maiores empresas da B3 em Valor de Mercado",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "price", "pl", "pvp", "dy", "netMargin", "sector"]
    },
    {
      key: "dividend-yield",
      title: "Dividend Yield",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2L9 6h6l-3-4z"></path><path d="M6 10c0-2.2 2.7-4 6-4s6 1.8 6 4v6c0 2.8-2.7 5-6 5s-6-2.2-6-5v-6z"></path><text x="12" y="16" text-anchor="middle" font-size="7" fill="currentColor" stroke="none">$</text></svg>`,
      subtitle: "Maiores pagadoras de dividendos nos últimos 12 meses",
      filter: (a) => a.type === "Ações" && (a.dy || 0) > 0,
      defaultSort: { field: "dy", dir: "desc" },
      defaultCols: ["dy", "price", "pl", "pvp", "roe", "marketCapB", "sector"]
    },
    {
      key: "mais-baratas-graham",
      title: "Mais Baratas",
      badge: "Graham",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><circle cx="7" cy="7" r="1.5"></circle></svg>`,
      subtitle: "Fórmula de Benjamin Graham: √(22,5 × LPA × VPA)",
      filter: (a) => a.type === "Ações" && a.grahamPrice > 0,
      defaultSort: { field: "grahamUpside", dir: "desc" },
      defaultCols: ["price", "grahamPrice", "grahamUpside", "pl", "pvp", "dy", "sector"]
    },
    {
      key: "margem-liquida",
      title: "Margem Líquida",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"></path><path d="M22 12A10 10 0 0 0 12 2v10z"></path></svg>`,
      subtitle: "Empresas com maior eficiência de conversão de receita em lucro",
      filter: (a) => a.type === "Ações" && a.netMargin != null,
      defaultSort: { field: "netMargin", dir: "desc" },
      defaultCols: ["netMargin", "roe", "pl", "price", "marketCapB", "dy", "sector"]
    },
    {
      key: "buy-and-hold",
      title: "Melhores Para Buy And Hold",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="8" y1="20" x2="8" y2="12"></line><line x1="12" y1="20" x2="12" y2="8"></line><line x1="16" y1="20" x2="16" y2="14"></line></svg>`,
      subtitle: "Combinação de lucro recorrente, ROE elevado, DY e valuation",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "bhScore", dir: "desc" },
      defaultCols: ["bhScore", "roe", "dy", "pl", "pvp", "netMargin", "sector"]
    },
    {
      key: "mais-queridas",
      title: "As mais queridas",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="5"></circle><path d="M5 8c-1.5 2.5-1.5 5.5 0 8M19 8c1.5 2.5 1.5 5.5 0 8"></path></svg>`,
      subtitle: "Ações mais presentes nas carteiras dos investidores",
      filter: (a) => a.type === "Ações" && a.popularityRank != null,
      defaultSort: { field: "popularityRank", dir: "asc" },
      defaultCols: ["price", "dy", "pl", "pvp", "roe", "marketCapB", "sector"]
    },
    {
      key: "mais-baratas-bazin",
      title: "Mais Baratas",
      badge: "Bazin",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><circle cx="7" cy="7" r="1.5"></circle></svg>`,
      subtitle: "Método Décio Bazin: Preço Teto para Dividend Yield mínimo de 6%",
      filter: (a) => a.type === "Ações" && a.bazinPrice > 0,
      defaultSort: { field: "bazinUpside", dir: "desc" },
      defaultCols: ["price", "bazinPrice", "bazinUpside", "dy", "pl", "pvp", "sector"]
    },
    {
      key: "maiores-receitas",
      title: "Maiores Receitas",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="4 14 9 9 13 13 20 6"></polyline><line x1="6" y1="20" x2="6" y2="16"></line><line x1="12" y1="20" x2="12" y2="15"></line><line x1="18" y1="20" x2="18" y2="11"></line></svg>`,
      subtitle: "Maiores faturamentos líquidos acumulados em 12 meses",
      filter: (a) => a.type === "Ações" && a.revenueB != null,
      defaultSort: { field: "revenueB", dir: "desc" },
      defaultCols: ["revenueB", "netProfitB", "netMargin", "marketCapB", "pl", "price", "sector"]
    },
    {
      key: "maiores-lucros",
      title: "Maiores Lucros",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="7" r="3"></circle><circle cx="6" cy="17" r="3"></circle><circle cx="18" cy="17" r="3"></circle></svg>`,
      subtitle: "Empresas com maior lucro líquido acumulado em 12 meses",
      filter: (a) => a.type === "Ações" && a.netProfitB != null,
      defaultSort: { field: "netProfitB", dir: "desc" },
      defaultCols: ["netProfitB", "revenueB", "netMargin", "roe", "pl", "marketCapB", "sector"]
    },
    {
      key: "maiores-roes",
      title: "Maiores ROEs",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"></rect><polyline points="7 14 11 10 14 13 18 9"></polyline></svg>`,
      subtitle: "Maior Retorno sobre o Patrimônio Líquido (ROE)",
      filter: (a) => a.type === "Ações" && a.roe != null,
      defaultSort: { field: "roe", dir: "desc" },
      defaultCols: ["roe", "netMargin", "pl", "pvp", "dy", "price", "sector"]
    },
    {
      key: "menores-pls",
      title: "Menores PLs",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"></circle><path d="M5 18c2-2 5-3 7-3s5 1 7 3"></path></svg>`,
      subtitle: "Menor relação Preço / Lucro (empresas lucrativas)",
      filter: (a) => a.type === "Ações" && a.pl != null && a.pl > 0,
      defaultSort: { field: "pl", dir: "asc" },
      defaultCols: ["pl", "pvp", "dy", "roe", "price", "marketCapB", "sector"]
    },
    {
      key: "maiores-altas-24h",
      title: "Maiores Altas",
      badge: "24 horas",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "Maiores valorizações no pregão atual",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "change24h", dir: "desc" },
      defaultCols: ["change24h", "price", "ret1M", "ret1A", "dy", "marketCapB", "sector"]
    },
    {
      key: "maiores-altas-30d",
      title: "Maiores Altas em 30 dias",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "Desempenho acumulado nos últimos 30 dias",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "ret1M", dir: "desc" },
      defaultCols: ["ret1M", "price", "change24h", "ret1A", "pl", "dy", "sector"]
    },
    {
      key: "maiores-altas-12m",
      title: "Maiores altas Últ. 12 meses",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "Maior valorização acumulada em 1 ano",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "ret1A", dir: "desc" },
      defaultCols: ["ret1A", "price", "dy", "pl", "pvp", "roe", "sector"]
    },
    {
      key: "maiores-baixas-24h",
      title: "Maiores Baixas",
      badge: "24 horas",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="4 7 10 13 14 9 20 15"></polyline><polyline points="15 15 20 15 20 10"></polyline></svg>`,
      subtitle: "Maiores quedas registradas nas últimas 24 horas",
      filter: (a) => a.type === "Ações",
      defaultSort: { field: "change24h", dir: "asc" },
      defaultCols: ["change24h", "price", "ret1M", "pl", "pvp", "dy", "sector"]
    },
    {
      key: "maiores-caixas",
      title: "Maiores Caixas",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"></rect><circle cx="12" cy="12" r="2.5"></circle></svg>`,
      subtitle: "Empresas com maior disponibilidade de caixa e equivalentes",
      filter: (a) => a.type === "Ações" && a.cashB != null,
      defaultSort: { field: "cashB", dir: "desc" },
      defaultCols: ["cashB", "marketCapB", "netProfitB", "pl", "dy", "price", "sector"]
    },
    {
      key: "maiores-cresc-lucro",
      title: "Maiores Cresc. Lucro",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"></rect><polyline points="7 15 11 11 14 14 18 9"></polyline></svg>`,
      subtitle: "Crescimento anual composto do lucro nos últimos balanços anuais (até 3 anos)",
      filter: (a) => a.type === "Ações" && a.profitGrowth5y != null,
      defaultSort: { field: "profitGrowth5y", dir: "desc" },
      defaultCols: ["profitGrowth5y", "revGrowth5y", "roe", "pl", "netMargin", "price", "sector"]
    },
    {
      key: "maiores-cresc-receita",
      title: "Maiores Cresc. Receitas",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"></rect><polyline points="7 15 11 11 14 14 18 9"></polyline></svg>`,
      subtitle: "Crescimento anual composto da receita nos últimos balanços anuais (até 3 anos)",
      filter: (a) => a.type === "Ações" && a.revGrowth5y != null,
      defaultSort: { field: "revGrowth5y", dir: "desc" },
      defaultCols: ["revGrowth5y", "profitGrowth5y", "revenueB", "netMargin", "pl", "price", "sector"]
    }
  ],
  fiis: [
    {
      key: "fiis-dy",
      title: "Maiores Dividend Yields",
      badge: "12 meses",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"></circle><text x="12" y="15" text-anchor="middle" font-size="8" fill="currentColor" stroke="none">$</text></svg>`,
      subtitle: "Fundos Imobiliários com maior retorno em proventos",
      filter: (a) => a.type === "FIIs",
      defaultSort: { field: "dy", dir: "desc" },
      defaultCols: ["dy", "pvp", "price", "marketCapB", "ret1A", "sector"]
    },
    {
      key: "fiis-pvp",
      title: "Mais Descontados (P/VP)",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path></svg>`,
      subtitle: "FIIs negociados abaixo do valor patrimonial",
      filter: (a) => a.type === "FIIs",
      defaultSort: { field: "pvp", dir: "asc" },
      defaultCols: ["pvp", "dy", "price", "marketCapB", "ret1A", "sector"]
    },
    {
      key: "fiis-patrimonio",
      title: "Maior Valor de Mercado",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="16" height="16" rx="2"></rect></svg>`,
      subtitle: "Maiores FIIs da B3 em capitalização",
      filter: (a) => a.type === "FIIs",
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "dy", "pvp", "price", "ret1A", "sector"]
    },
    {
      key: "fiis-queridos",
      title: "Os mais queridos",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="5"></circle></svg>`,
      subtitle: "FIIs favoritos dos investidores",
      filter: (a) => a.type === "FIIs" && a.popularityRank != null,
      defaultSort: { field: "popularityRank", dir: "asc" },
      defaultCols: ["price", "dy", "pvp", "marketCapB", "ret1A", "sector"]
    }
  ],
  stocks: [
    {
      key: "stocks-cap",
      title: "Maior Capitalização",
      badge: "EUA",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="7" r="3"></circle><circle cx="6" cy="17" r="3"></circle><circle cx="18" cy="17" r="3"></circle></svg>`,
      subtitle: "Gigantes americanas por valor de mercado (US$ Bi)",
      filter: (a) => a.type === "Stocks / Internacional",
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "pl", "pvp", "dy", "price", "roe", "sector"]
    },
    {
      key: "stocks-dy",
      title: "Dividend Yield",
      badge: "Dólar",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"></circle><text x="12" y="15" text-anchor="middle" font-size="8" fill="currentColor" stroke="none">$</text></svg>`,
      subtitle: "Pagadoras de dividendos em dólar",
      filter: (a) => a.type === "Stocks / Internacional",
      defaultSort: { field: "dy", dir: "desc" },
      defaultCols: ["dy", "price", "pl", "roe", "marketCapB", "sector"]
    },
    {
      key: "stocks-altas",
      title: "Maiores Altas (12M)",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "Maior valorização em 12 meses no mercado americano",
      filter: (a) => a.type === "Stocks / Internacional",
      defaultSort: { field: "ret1A", dir: "desc" },
      defaultCols: ["ret1A", "price", "pl", "roe", "marketCapB", "sector"]
    },
    {
      key: "stocks-roe",
      title: "Maiores ROEs",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="4 14 9 9 13 13 20 6"></polyline></svg>`,
      subtitle: "Maior retorno sobre patrimônio líquido",
      filter: (a) => a.type === "Stocks / Internacional" && a.roe != null,
      defaultSort: { field: "roe", dir: "desc" },
      defaultCols: ["roe", "netMargin", "pl", "price", "marketCapB", "sector"]
    }
  ],
  bdrs: [
    {
      key: "bdrs-cap",
      title: "Maior Capitalização",
      badge: "B3",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="7" r="3"></circle><circle cx="6" cy="17" r="3"></circle><circle cx="18" cy="17" r="3"></circle></svg>`,
      subtitle: "Principais BDRs negociados na B3",
      filter: (a) => a.type === "BDRs",
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "pl", "dy", "price", "ret1A", "sector"]
    },
    {
      key: "bdrs-altas",
      title: "Maiores Altas (12M)",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "BDRs com maior valorização em 12 meses",
      filter: (a) => a.type === "BDRs",
      defaultSort: { field: "ret1A", dir: "desc" },
      defaultCols: ["ret1A", "price", "pl", "roe", "sector"]
    }
  ],
  cripto: [
    {
      key: "cripto-cap",
      title: "Maior Capitalização",
      badge: "Mercado",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"></polygon></svg>`,
      subtitle: "Criptoativos ordenados por valor de mercado",
      filter: (a) => a.type === "Criptomoedas",
      defaultSort: { field: "marketCapB", dir: "desc" },
      defaultCols: ["marketCapB", "price", "change24h", "ret1M", "ret1A", "sector"]
    },
    {
      key: "cripto-altas",
      title: "Maiores Altas (12M)",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>`,
      subtitle: "Desempenho acumulado em 12 meses",
      filter: (a) => a.type === "Criptomoedas",
      defaultSort: { field: "ret1A", dir: "desc" },
      defaultCols: ["ret1A", "price", "change24h", "ret1M", "marketCapB", "sector"]
    }
  ],
  tesouro: [
    {
      key: "tesouro-ipca",
      title: "Tesouro IPCA+",
      badge: "Inflação",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>`,
      subtitle: "Títulos atrelados ao IPCA, ordenados pela maior taxa real de compra",
      filter: (a) => a.type === "Tesouro Direto" && a.tesouroTipo?.includes("IPCA"),
      defaultSort: { field: "taxaCompra", dir: "desc" },
      defaultCols: ["taxaCompra", "puCompra", "vencimentoTs", "taxaVenda", "puVenda", "change24h"]
    },
    {
      key: "tesouro-prefixado",
      title: "Tesouro Prefixado",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`,
      subtitle: "Taxa definida na compra, ordenados pela maior taxa",
      filter: (a) => a.type === "Tesouro Direto" && a.tesouroTipo?.includes("Prefixado"),
      defaultSort: { field: "taxaCompra", dir: "desc" },
      defaultCols: ["taxaCompra", "puCompra", "vencimentoTs", "taxaVenda", "puVenda", "change24h"]
    },
    {
      key: "tesouro-selic",
      title: "Tesouro Selic",
      badge: "Reserva",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l8 4v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z"></path></svg>`,
      subtitle: "Pós-fixados (Selic + ágio/deságio), ideais para reserva de emergência",
      filter: (a) => a.type === "Tesouro Direto" && a.tesouroTipo?.includes("Selic"),
      defaultSort: { field: "vencimentoTs", dir: "asc" },
      defaultCols: ["taxaCompra", "puCompra", "vencimentoTs", "taxaVenda", "puVenda", "change24h"]
    },
    {
      key: "tesouro-renda-educa",
      title: "Renda+ e Educa+",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10L12 5 2 10l10 5 10-5z"></path><path d="M6 12v5c3 2 9 2 12 0v-5"></path></svg>`,
      subtitle: "Títulos para aposentadoria (Renda+) e educação (Educa+)",
      filter: (a) => a.type === "Tesouro Direto" && /Renda\+|Educa\+/.test(a.tesouroTipo || ""),
      defaultSort: { field: "vencimentoTs", dir: "asc" },
      defaultCols: ["taxaCompra", "puCompra", "vencimentoTs", "puVenda", "sector", "change24h"]
    },
    {
      key: "tesouro-todos",
      title: "Todos os Títulos",
      badge: "Hoje",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 22 7 12 2"></polygon><line x1="6" y1="7" x2="6" y2="18"></line><line x1="12" y1="7" x2="12" y2="18"></line><line x1="18" y1="7" x2="18" y2="18"></line><line x1="3" y1="21" x2="21" y2="21"></line></svg>`,
      subtitle: "Todos os títulos à venda hoje, com taxas e preços oficiais",
      filter: (a) => a.type === "Tesouro Direto",
      defaultSort: { field: "vencimentoTs", dir: "asc" },
      defaultCols: ["sector", "taxaCompra", "puCompra", "vencimentoTs", "taxaVenda", "puVenda"]
    }
  ]
};

/* DADOS REAIS DOS RANKINGS
   Antes os rankings usavam só os ~40 ativos do catálogo com números fixos (P/L, DY, ROE, variações
   de meses atrás). Agora: universo maior e fundamentos, variações e DY reais do Yahoo Finance
   (via servidor de dados), atualizados a cada 12 horas. Sem servidor: valores de referência, avisando. */
const RANKING_EXTRA_UNIVERSE = {
  "Ações": [
    "PETR4", "VALE3", "ITUB4", "BBDC4", "BBAS3", "B3SA3", "ABEV3", "WEGE3", "RENT3", "SUZB3", "EQTL3", "RDOR3",
    "RADL3", "PRIO3", "GGBR4", "GOAU4", "CSNA3", "USIM5", "JBSS3", "BBSE3", "CMIG4", "SBSP3", "VIVT3", "TIMS3",
    "LREN3", "MGLU3", "HAPV3", "RAIL3", "MOTV3", "EMBJ3", "KLBN11", "CSAN3", "VBBR3", "UGPA3", "CPFE3", "EGIE3",
    "TAEE11", "ENGI11", "ALUP11", "SAPR11", "CSMG3", "CXSE3", "PSSA3", "BPAC11", "SANB11", "ITSA4", "BRAP4",
    "CMIN3", "CYRE3", "MRVE3", "DIRR3", "EZTC3", "TOTS3", "LWSA3", "HYPE3", "FLRY3", "ODPV3", "SMTO3", "SLCE3",
    "KEPL3", "POMO4", "RAPT4", "TUPY3", "LEVE3", "VULC3", "GRND3", "ALPA4", "MDIA3", "ASAI3", "BEEF3", "ABCB4",
    "BRSR6", "CAML3", "YDUQ3", "COGN3", "IRBR3", "STBP3", "POSI3", "INTB3", "MULT3", "ALOS3", "IGTI11", "RECV3",
    "AURE3", "NEOE3", "ISAE4", "CPLE3", "AZZA3", "ELET3", "ELET6", "BBDC3", "PETR3", "ITUB3", "VIVA3", "SIMH3"
  ],
  FIIs: [
    "KNCR11", "MXRF11", "HGLG11", "XPML11", "XPLG11", "VISC11", "KNRI11", "BTLG11", "HGRU11", "KNIP11", "IRDM11",
    "CPTS11", "RECR11", "VGHF11", "TRXF11", "HGRE11", "PVBI11", "BRCO11", "RBRF11", "TGAR11", "KNSC11", "HSML11",
    "MALL11", "RZTR11", "VILG11", "JSRE11", "GGRC11", "ALZR11", "KNHY11", "HCTR11", "BTCI11", "MCCI11", "RBRR11"
  ],
  "Stocks / Internacional": [
    "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "BRK-B", "JPM", "V", "MA", "JNJ", "PG", "KO", "PEP",
    "XOM", "CVX", "WMT", "HD", "AVGO", "LLY", "UNH", "COST", "ABBV", "MRK", "NFLX", "AMD", "DIS", "O", "SGOV"
  ],
  BDRs: ["AAPL34", "MSFT34", "NVDC34", "AMZO34", "GOGL34", "M1TA34", "TSLA34", "BERK34", "JPMC34", "VISA34", "NFLX34", "COCA34"],
  Criptomoedas: ["BTC", "ETH", "SOL", "XRP", "BNB", "ADA", "DOGE", "LTC", "LINK", "DOT", "AVAX", "TRX"]
};
const RANKING_CLASS_TYPES = { acoes: "Ações", fiis: "FIIs", stocks: "Stocks / Internacional", bdrs: "BDRs", cripto: "Criptomoedas", tesouro: "Tesouro Direto" };
const RANKING_EXTRA_TYPE = {};
Object.entries(RANKING_EXTRA_UNIVERSE).forEach(([type, list]) => list.forEach((t) => (RANKING_EXTRA_TYPE[t] ??= type)));

const YAHOO_SECTOR_PT = {
  // Mesmos nomes do catálogo (antes "Energy" virava um setor a mais e o filtro mostrava dois de petróleo)
  "Financial Services": "Financeiro", Energy: "Petróleo, Gás e Biocombustíveis", "Basic Materials": "Materiais Básicos",
  Utilities: "Utilidade Pública", Industrials: "Bens Industriais", "Consumer Defensive": "Consumo não Cíclico",
  "Consumer Cyclical": "Consumo Cíclico", "Communication Services": "Comunicações", Technology: "Tecnologia",
  Healthcare: "Saúde", "Real Estate": "Imobiliário"
};

const RANKING_CACHE_KEY = "investe_ranking_cache_v1";
const RANKING_TTL_MS = 12 * 60 * 60 * 1000;
const rankingData = { byTicker: {}, loadingClass: {}, progress: {}, failedAt: {} };
(function hydrateRankingCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(RANKING_CACHE_KEY) || "{}");
    Object.entries(saved).forEach(([t, v]) => {
      if (v && v.data && Date.now() - v.at < 3 * RANKING_TTL_MS) rankingData.byTicker[t] = v; // velho serve até atualizar
    });
  } catch (e) {}
})();

function rankingSymbolFor(ticker, type) {
  if (type === "Criptomoedas") return `${ticker}-USD`; // o Yahoo não tem mais pares em R$; convertemos pelo dólar
  return yahooSymbolFor(ticker, type);
}

function getRankingTickers(rClass) {
  const type = RANKING_CLASS_TYPES[rClass];
  const set = new Set(ASSET_CATALOG.filter((a) => a.type === type).map((a) => a.ticker));
  (RANKING_EXTRA_UNIVERSE[type] || []).forEach((t) => set.add(t));
  return [...set];
}

async function ensureRankingData(rClass) {
  if (rClass === "tesouro") return fetchTesouroPrices();
  if (!hasDataProxy() || rankingData.loadingClass[rClass]) return;
  const type = RANKING_CLASS_TYPES[rClass];
  const now = Date.now();
  const pending = getRankingTickers(rClass).filter((t) => {
    const e = rankingData.byTicker[t];
    if (e && now - e.at < RANKING_TTL_MS) return false;
    return !(rankingData.failedAt[t] && now - rankingData.failedAt[t] < 30 * 60 * 1000);
  });
  if (type === "Criptomoedas") pending.forEach((t) => getRealReturns(t, type)); // variações em R$ (AwesomeAPI)
  if (!pending.length) return;

  rankingData.loadingClass[rClass] = true;
  rankingData.progress[rClass] = { done: 0, total: pending.length };
  const rerender = () => {
    if (document.getElementById("view-ranking-detail")?.classList.contains("active")) renderRankingDetailView();
    if (document.getElementById("view-rankings")?.classList.contains("active")) renderRankingsDataStatus();
  };
  rerender();
  try {
    const batches = [];
    for (let i = 0; i < pending.length; i += 10) batches.push(pending.slice(i, i + 10));
    // 2 lotes por vez: rápido sem sobrecarregar o servidor
    const runBatch = async (batch) => {
      const symOf = {};
      batch.forEach((t) => (symOf[rankingSymbolFor(t, type)] = t));
      const json = await proxyFetch("/fundamentals", { symbols: Object.keys(symOf).join(",") }, 30000);
      Object.entries(symOf).forEach(([sym, t]) => {
        const data = json?.results?.[sym];
        if (data && data.price > 0) rankingData.byTicker[t] = { at: Date.now(), data };
        else rankingData.failedAt[t] = Date.now();
      });
      rankingData.progress[rClass].done += batch.length;
      rerender();
    };
    for (let i = 0; i < batches.length; i += 2) {
      await Promise.all(batches.slice(i, i + 2).map(runBatch));
    }
    const toSave = {};
    Object.entries(rankingData.byTicker).forEach(([t, v]) => (toSave[t] = v));
    safeLocalSet(RANKING_CACHE_KEY, JSON.stringify(toSave));
  } finally {
    rankingData.loadingClass[rClass] = false;
    rerender();
  }
}

// Ativo da lista ampliada que não está no catálogo: monta a ficha com os dados reais carregados
function buildRankingExtraAsset(ticker) {
  const type = RANKING_EXTRA_TYPE[ticker];
  const f = rankingData.byTicker[ticker]?.data;
  if (!type || !f) return null;
  return {
    ticker, name: f.name || ticker, type,
    sector: type === "FIIs" ? "FII" : type === "Criptomoedas" ? "Criptomoeda" : YAHOO_SECTOR_PT[f.sector] || f.sector || "—",
    price: f.price, changePct: f.changePct || 0, color: "#23262f", badge: ticker.replace(/\d+$/, "").slice(0, 4),
    popularityRank: null, returns: {}
  };
}

function renderRankingsDataStatus() {
  const el = document.getElementById("rankings-data-status");
  if (el) el.textContent = getRankingStatusText(state.rankingClass);
}

function getRankingStatusText(rClass) {
  if (rClass === "tesouro") {
    if (!hasDataProxy()) return "Preços oficiais do Tesouro precisam do servidor de dados (veja o LEIA-ME). Mostrando referência.";
    if (!tesouroState.dataBase) return "Carregando preços e taxas oficiais do Tesouro Direto…";
    return `Preços e taxas oficiais do Tesouro Direto de ${tesouroState.dataBase.split("-").reverse().join("/")} (Tesouro Transparente).`;
  }
  if (!hasDataProxy()) return "Sem o servidor de dados: valores de referência do catálogo, que podem estar desatualizados.";
  const prog = rankingData.progress[rClass];
  if (rankingData.loadingClass[rClass] && prog) return `Carregando dados reais… ${prog.done} de ${prog.total} ativos.`;
  const ats = getRankingTickers(rClass).map((t) => rankingData.byTicker[t]?.at).filter(Boolean);
  if (!ats.length) return "Não foi possível carregar os dados reais agora. Mostrando valores de referência.";
  const d = new Date(Math.min(...ats));
  return `Dados reais (Yahoo Finance) atualizados em ${d.toLocaleDateString("pt-BR")} às ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`;
}

function enrichAssetRankingMetrics(baseAsset) {
  // Mescla os dados reais (quando carregados) por cima do catálogo
  const f = rankingData.byTicker[baseAsset.ticker]?.data;
  const isCrypto = baseAsset.type === "Criptomoedas";
  const fx = isCrypto ? state.dollar.price || 0 : 1; // cripto vem em US$ do Yahoo
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const asset = { ...baseAsset, isRealData: !!f };
  if (f) {
    asset.price = f.price * fx;
    asset.changePct = f.changePct ?? asset.changePct;
    asset.quoteCurrency = isCrypto ? "BRL" : f.currency;
    asset.finCurrency = f.financialCurrency || f.currency;
    asset.marketCapB = num(f.marketCap) !== null ? (f.marketCap * fx) / 1e9 : null;
    if (!isCrypto) {
      asset.pl = num(f.pl);
      asset.pvp = num(f.pvp);
      asset.roe = num(f.roe);
      asset.netMargin = num(f.netMargin);
      asset.revenueB = num(f.revenue) !== null ? f.revenue / 1e9 : null;
      asset.netProfitB = num(f.netProfit) !== null ? f.netProfit / 1e9 : null;
      asset.cashB = num(f.cash) !== null ? f.cash / 1e9 : null;
      asset.lpa = num(f.eps);
      asset.vpa = num(f.bvps);
      asset.dy = num(f.dy) ?? 0;
      asset.div12m = num(f.div12m);
      asset.neverLostMoney = f.neverLostMoney === true;
      asset.profitGrowth5y = num(f.profitGrowth);
      asset.revGrowth5y = num(f.revGrowth);
      // Dado incoerente do Yahoo (ex.: P/L 0,00 com LPA gigante) não entra em P/L nem em Graham
      if (asset.pl !== null && asset.pl < 1) {
        asset.pl = f.marketCap > 0 && f.netProfit > 0 ? f.marketCap / f.netProfit : null;
        asset.lpa = null; // Graham passa a usar preço ÷ P/L
      }
      // Units (ex.: BPAC11 = 1 ON + 2 PN): o Yahoo divide lucro e patrimônio por ação, não por unit.
      // Pela empresa inteira não tem erro: P/L = valor de mercado ÷ lucro; P/VP = valor de mercado ÷ patrimônio.
      if (asset.type === "Ações" && /11$/.test(asset.ticker) && f.marketCap > 0 && f.netProfit) {
        asset.pl = f.netProfit > 0 ? f.marketCap / f.netProfit : null;
        const equity = f.roe ? f.netProfit / (f.roe / 100) : null;
        asset.pvp = equity > 0 ? f.marketCap / equity : null;
        asset.lpa = null; // Graham passa a usar preço ÷ P/L e preço ÷ P/VP (por unit)
        asset.vpa = null;
      }
    }
    asset.returns = { "1M": num(f.returns?.["1M"]), "1A": num(f.returns?.["1A"]) };
  }
  if (isCrypto) {
    const rr = realReturnsCache[asset.ticker];
    if (rr?.status === "ok" && rr.data?.padrao) asset.returns = { "1M": rr.data.padrao["1M"] ?? null, "1A": rr.data.padrao["1A"] ?? null };
  }
  if (asset.tesouro) {
    Object.assign(asset, {
      tesouroTipo: asset.tesouro.tipo,
      taxaCompra: asset.tesouro.taxaCompra,
      taxaVenda: asset.tesouro.taxaVenda,
      puCompra: asset.tesouro.puCompra,
      puVenda: asset.tesouro.puVenda,
      vencimento: asset.tesouro.vencimento,
      vencimentoTs: new Date(`${asset.tesouro.vencimento}T00:00:00`).getTime()
    });
  }

  const live = state.liveQuotes[asset.ticker];
  const price = live && live.price > 0 ? live.price : asset.price;
  const change24h = live && live.price > 0 ? live.changePct : asset.changePct;
  const ret1M = asset.returns?.["1M"] ?? null;
  const ret1A = asset.returns?.["1A"] ?? null;

  // Cálculo Graham: VI = sqrt(22.5 * LPA * VPA)
  const lpa = asset.lpa || (asset.pl > 0 ? price / asset.pl : 0);
  const vpa = asset.vpa || (asset.pvp > 0 ? price / asset.pvp : 0);
  const grahamPrice = lpa > 0 && vpa > 0 ? Math.sqrt(22.5 * lpa * vpa) : 0;
  const grahamUpside = grahamPrice > 0 ? ((grahamPrice - price) / price) * 100 : null;

  // Cálculo Bazin: Preço Teto = Dividendo Anual por Ação / 0.06 (dividendos reais pagos em 12 meses)
  const annualDiv = asset.div12m > 0 ? asset.div12m : price * ((asset.dy || 0) / 100);
  if (f && price > 0 && asset.div12m != null) asset.dy = (asset.div12m / price) * 100;
  const bazinPrice = annualDiv > 0 ? annualDiv / 0.06 : 0;
  const bazinUpside = bazinPrice > 0 ? ((bazinPrice - price) / price) * 100 : null;

  // Score Buy & Hold (0-100)
  let bhScore = 40;
  if (asset.neverLostMoney) bhScore += 20;
  if ((asset.roe || 0) >= 15) bhScore += 15;
  if ((asset.dy || 0) >= 6) bhScore += 12;
  if ((asset.pl || 99) > 0 && (asset.pl || 99) <= 15) bhScore += 8;
  if ((asset.netMargin || 0) >= 12) bhScore += 5;
  bhScore = Math.min(99, bhScore);

  return {
    ...asset,
    price,
    changePct: change24h,
    change24h,
    ret1M,
    ret1A,
    grahamPrice,
    grahamUpside,
    bazinPrice,
    bazinUpside,
    bhScore
  };
}

function getAllRankingDefinitions() {
  return Object.values(RANKING_CATEGORIES_BY_CLASS).flat();
}

function openRankingsHub(rClass = "acoes", returnTo = "home") {
  state.rankingClass = rClass || "acoes";
  state.rankingReturnView = returnTo;
  renderRankingsHubView();
  switchActiveView("rankings");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderRankingsHubView() {
  document.querySelectorAll("#rankings-class-pills [data-rclass]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-rclass") === state.rankingClass);
  });

  const grid = document.getElementById("rankings-category-grid");
  if (!grid) return;

  const cards = RANKING_CATEGORIES_BY_CLASS[state.rankingClass] || RANKING_CATEGORIES_BY_CLASS.acoes;
  // Já começa a buscar os dados reais da classe enquanto a pessoa escolhe o ranking
  ensureRankingData(state.rankingClass);
  renderRankingsDataStatus();
  grid.innerHTML = cards
    .map(
      (item) => `
      <button type="button" class="ranking-category-tile" data-open-ranking-key="${item.key}">
        <div class="ranking-tile-icon">${item.icon}</div>
        <div class="ranking-tile-title">${item.title}</div>
        ${item.badge ? `<span class="ranking-tile-badge">${item.badge}</span>` : ""}
      </button>
    `
    )
    .join("");

  grid.querySelectorAll("[data-open-ranking-key]").forEach((tile) => {
    tile.addEventListener("click", () => {
      openRankingDetailView(tile.getAttribute("data-open-ranking-key"));
    });
  });
}

function openRankingDetailView(rankingKey) {
  const def = getAllRankingDefinitions().find((r) => r.key === rankingKey) || RANKING_CATEGORIES_BY_CLASS.acoes[0];
  state.activeRankingKey = def.key;
  state.rankingSectorFilter = "TODOS";
  state.rankingSearchQuery = "";
  state.rankingSort = { ...def.defaultSort };
  state.rankingVisibleCols = [...def.defaultCols];

  const searchInp = document.getElementById("ranking-search-input");
  if (searchInp) searchInp.value = "";
  document.getElementById("ranking-columns-drawer")?.classList.add("hidden");

  renderRankingDetailView();
  switchActiveView("ranking-detail");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderRankingDetailView() {
  const def = getAllRankingDefinitions().find((r) => r.key === state.activeRankingKey) || RANKING_CATEGORIES_BY_CLASS.acoes[0];
  const fullTitle = def.badge ? `${def.title} (${def.badge})` : def.title;

  document.getElementById("ranking-detail-title").textContent = fullTitle;
  document.getElementById("ranking-detail-subtitle").textContent = def.subtitle;

  const rClass = Object.keys(RANKING_CATEGORIES_BY_CLASS).find((c) => RANKING_CATEGORIES_BY_CLASS[c].includes(def)) || "acoes";
  ensureRankingData(rClass);
  const statusEl = document.getElementById("ranking-detail-status");
  if (statusEl) statusEl.textContent = getRankingStatusText(rClass);

  // Universo: catálogo + lista ampliada (só os que já têm dados reais carregados)
  const catalogTickers = new Set(ASSET_CATALOG.map((a) => a.ticker));
  const extras = Object.keys(RANKING_EXTRA_TYPE)
    .filter((t) => !catalogTickers.has(t))
    .map(buildRankingExtraAsset)
    .filter(Boolean);
  const enrichedCatalog = [...ASSET_CATALOG.filter((a) => !a.tesouroInactive), ...extras]
    .map(enrichAssetRankingMetrics)
    .filter(def.filter);

  // Popular seletor de setores dinamicamente
  const sectorSel = document.getElementById("ranking-sector-select");
  if (sectorSel) {
    const sectors = [...new Set(enrichedCatalog.map((a) => a.sector).filter(Boolean))].sort();
    sectorSel.innerHTML =
      `<option value="TODOS">Todos os setores</option>` +
      sectors.map((s) => `<option value="${escapeHtml(s)}" ${s === state.rankingSectorFilter ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
  }

  // Popular chips de colunas visíveis no drawer
  const chipsContainer = document.getElementById("ranking-columns-chips");
  if (chipsContainer) {
    chipsContainer.innerHTML = Object.entries(RANKING_COLUMNS_DEF)
      .filter(([colKey]) => (rClass === "tesouro" ? TESOURO_RANK_COLS.includes(colKey) : !TESOURO_RANK_COLS.includes(colKey) || colKey === "sector" || colKey === "change24h"))
      .map(([colKey, colMeta]) => {
        const isActive = state.rankingVisibleCols.includes(colKey);
        return `<button type="button" class="col-toggle-chip ${isActive ? "active" : ""}" data-toggle-rcol="${colKey}">${colMeta.label}</button>`;
      })
      .join("");

    chipsContainer.querySelectorAll("[data-toggle-rcol]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const colKey = chip.getAttribute("data-toggle-rcol");
        if (state.rankingVisibleCols.includes(colKey)) {
          if (state.rankingVisibleCols.length > 1) {
            state.rankingVisibleCols = state.rankingVisibleCols.filter((c) => c !== colKey);
          }
        } else {
          state.rankingVisibleCols.push(colKey);
        }
        renderRankingDetailView();
      });
    });
  }

  // Filtrar por setor e busca
  const q = (state.rankingSearchQuery || "").trim().toUpperCase();
  const filtered = enrichedCatalog.filter((a) => {
    if (state.rankingSectorFilter !== "TODOS" && a.sector !== state.rankingSectorFilter) return false;
    if (q && !a.ticker.includes(q) && !a.name.toUpperCase().includes(q)) return false;
    return true;
  });

  // Ordenação
  const { field, dir } = state.rankingSort;
  const mult = dir === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    if (field === "ticker") return a.ticker.localeCompare(b.ticker) * mult;
    if (field === "sector") return (a.sector || "").localeCompare(b.sector || "") * mult;
    const valA = a[field] ?? (dir === "asc" ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER);
    const valB = b[field] ?? (dir === "asc" ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER);
    return (Number(valA) - Number(valB)) * mult;
  });

  // Renderizar cabeçalho da tabela
  const thead = document.getElementById("ranking-table-head");
  const tbody = document.getElementById("ranking-table-body");
  if (!thead || !tbody) return;

  const getArrow = (colKey) => {
    if (state.rankingSort.field !== colKey) return "⇅";
    return state.rankingSort.dir === "asc" ? "↑" : "↓";
  };

  thead.innerHTML = `
    <tr>
      <th class="sticky-col-asset" data-rsort="ticker">Ativo <span class="th-sort-ind">${getArrow("ticker")}</span></th>
      ${state.rankingVisibleCols
        .map((colKey) => {
          const meta = RANKING_COLUMNS_DEF[colKey];
          if (!meta) return "";
          const infoBtn = meta.infoKey
            ? `<button type="button" class="th-info-dot" data-info-key="${meta.infoKey}" aria-label="Explicar ${meta.label}">!</button>`
            : "";
          return `<th data-rsort="${colKey}">${meta.label}${infoBtn} <span class="th-sort-ind">${getArrow(colKey)}</span></th>`;
        })
        .join("")}
    </tr>
  `;

  thead.querySelectorAll("[data-rsort]").forEach((th) => {
    th.addEventListener("click", (e) => {
      if (e.target.closest("[data-info-key]")) return;
      const sortKey = th.getAttribute("data-rsort");
      if (state.rankingSort.field === sortKey) {
        state.rankingSort.dir = state.rankingSort.dir === "asc" ? "desc" : "asc";
      } else {
        state.rankingSort.field = sortKey;
        state.rankingSort.dir = sortKey === "ticker" || sortKey === "sector" || sortKey === "pl" || sortKey === "pvp" ? "asc" : "desc";
      }
      renderRankingDetailView();
    });
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${state.rankingVisibleCols.length + 1}" style="text-align:center; padding:24px; color:var(--text-muted);">Nenhum ativo encontrado com os filtros atuais.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (asset) => `
      <tr data-open-ranked-asset="${asset.ticker}">
        <td class="sticky-col-asset">
          <div class="ranking-asset-cell">
            <span class="ranking-asset-logo" style="background:${asset.color}">${asset.badge}</span>
            <span class="ranking-asset-ticker">${asset.ticker}</span>
          </div>
        </td>
        ${state.rankingVisibleCols
          .map((colKey) => {
            const meta = RANKING_COLUMNS_DEF[colKey];
            if (!meta) return "";
            const formatted = meta.fmt(asset);
            const isPositiveMetric = ["change24h", "ret1M", "ret1A", "grahamUpside", "bazinUpside"].includes(colKey);
            let cls = "";
            if (isPositiveMetric && typeof asset[colKey] === "number") {
              cls = asset[colKey] >= 0 ? "var-up" : "var-down";
            }
            return `<td class="${cls}">${formatted}</td>`;
          })
          .join("")}
      </tr>
    `
    )
    .join("");

  tbody.querySelectorAll("[data-open-ranked-asset]").forEach((tr) => {
    tr.addEventListener("click", () => {
      openAssetDetailView(tr.getAttribute("data-open-ranked-asset"), "ranking-detail");
    });
  });
}

function renderAll() {
  renderMacroRates();
  renderPortfolioSelectors();
  renderTopMarquee();
  renderSummaryAndPositions();
}

function resizeImageToDataUrl(file, maxSize = 256, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

const EYE_OPEN_SVG = '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>';
const EYE_CLOSED_SVG = '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line>';

function applyPrivacyMode(hidden) {
  state.privacyHidden = !!hidden;
  document.body.classList.toggle("privacy-blur", state.privacyHidden);
  const eye = document.getElementById("eye-icon");
  if (eye) eye.innerHTML = state.privacyHidden ? EYE_CLOSED_SVG : EYE_OPEN_SVG;
}

function setOperationType(op) {
  state.operationType = op === "venda" ? "venda" : "compra";
  document.querySelectorAll("[data-op]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-op") === state.operationType);
  });
  syncAssetModalCurrencyLabels();
}

function closeAddAssetModal() {
  document.getElementById("add-asset-modal").classList.add("hidden");
  document.getElementById("ticker-suggestions")?.classList.add("hidden");
}

function openAddAssetModal(defaultType = null, defaultOp = "compra") {
  document.getElementById("add-asset-form").reset();
  if (defaultType && document.querySelector(`#asset-type option[value="${CSS.escape(defaultType)}"]`)) {
    document.getElementById("asset-type").value = defaultType;
  }
  setOperationType(defaultOp);
  document.getElementById("asset-date").value = localISODate();
  document.getElementById("asset-date").max = localISODate();
  document.getElementById("asset-costs").value = "0.00";
  recalculateModalTotals(false);
  document.getElementById("historical-price-badge").classList.add("hidden");
  document.getElementById("add-asset-modal").classList.remove("hidden");
}

function initEventListeners() {
  document.getElementById("btn-google-login")?.addEventListener("click", async () => {
    const btnLabel = document.getElementById("btn-google-login-label");
    const errEl = document.getElementById("auth-error");
    errEl.classList.add("hidden");
    btnLabel.textContent = "Conectando com Google...";

    if (!firebaseReady || !auth) {
      btnLabel.textContent = "Entrar com o Google";
      errEl.textContent = "Firebase Authentication indisponível neste navegador.";
      errEl.classList.remove("hidden");
      return;
    }

    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    try {
      await signInWithPopup(auth, provider);
    } catch (err) {
      btnLabel.textContent = "Entrar com o Google";
      if (err?.code === "auth/popup-blocked" || err?.code === "auth/operation-not-supported-in-this-environment") {
        await signInWithRedirect(auth, provider);
        return;
      }
      if (err?.code === "auth/unauthorized-domain") {
        errEl.textContent = `Domínio (${window.location.hostname}) não autorizado no Firebase Authentication.`;
      } else {
        errEl.textContent = `Não foi possível concluir o login (${err?.code || "erro"}).`;
      }
      errEl.classList.remove("hidden");
    }
  });

  const handleLogout = async () => {
    if (!window.confirm("Deseja sair da sua conta neste aparelho?")) return;
    if (firebaseReady && auth) {
      await signOut(auth);
    } else {
      stopCloudListeners();
      resetUserState();
      renderAll();
    }
  };
  document.getElementById("btn-logout-desktop")?.addEventListener("click", handleLogout);
  document.getElementById("btn-logout-mobile")?.addEventListener("click", handleLogout);

  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchActiveView(btn.getAttribute("data-view"));
    });
  });

  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchActiveView(btn.getAttribute("data-goto"));
    });
  });

  document.getElementById("btn-back-from-menu")?.addEventListener("click", () => {
    switchActiveView("home");
  });

  document.getElementById("btn-open-account-settings")?.addEventListener("click", () => {
    syncProfileUI();
    switchActiveView("account-settings");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  document.getElementById("btn-back-from-account")?.addEventListener("click", () => {
    switchActiveView("menu");
  });

  document.getElementById("account-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      showToast("Escolha um arquivo de imagem.");
      return;
    }
    try {
      // Reduz a foto antes de salvar: uma foto de celular (vários MB) estourava o limite
      // de 1 MB do documento no Firestore e o perfil deixava de sincronizar.
      state.profile.photo = await resizeImageToDataUrl(file, 256, 0.85);
      await saveUserProfile();
      showToast("Foto de perfil atualizada!");
    } catch (err) {
      console.error("Erro ao processar a foto:", err);
      showToast("Não foi possível usar essa imagem.");
    }
  });

  document.getElementById("btn-save-account-data")?.addEventListener("click", async () => {
    const newName = document.getElementById("acc-full-name").value.trim();
    const newPhone = document.getElementById("acc-phone").value.trim();
    if (newName) state.profile.name = newName;
    state.profile.phone = newPhone;
    await saveUserProfile();
    showToast("Dados da conta salvos!");
  });

  const prefMap = {
    "pref-keep-logged": "keepLogged",
    "pref-biometry": "biometry",
    "pref-notif-dividends": "notifDividends",
    "pref-notif-news": "notifNews",
    "pref-notif-comments": "notifComments"
  };
  Object.entries(prefMap).forEach(([elId, key]) => {
    document.getElementById(elId)?.addEventListener("change", async (e) => {
      state.profile.prefs[key] = e.target.checked;
      await saveUserProfile();
    });
  });

  document.querySelectorAll("[data-menu-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tool = btn.getAttribute("data-menu-tool");
      if (tool === "carteira") {
        switchActiveView("carteira");
      } else if (tool === "busca") {
        switchActiveView("busca");
      } else if (tool === "favoritos") {
        renderFavoritesView();
        switchActiveView("favorites");
      } else if (tool === "noticias") {
        state.newsReturnView = "menu";
        state.newsSourceFilter = "TODAS";
        document.querySelectorAll("#news-source-pills .tab-pill").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-news-source") === "TODAS");
        });
        renderNewsListsUI();
        switchActiveView("latest-news");
      } else if (tool === "agenda") {
        openDividendAgendaView("Ações", "menu");
      } else if (tool === "recomendadas") {
        renderRecommendedPortfoliosView();
        switchActiveView("recommended-portfolios");
      } else if (tool === "insights-hub" || tool === "insights") {
        state.insightsReturnView = "menu";
        switchActiveView("insights");
      } else if (tool === "rankings") {
        openRankingsHub("acoes", "menu");
      } else if (tool === "calculadoras") {
        state.calcReturnView = "menu";
        switchActiveView("calculators");
      } else if (tool === "guia") {
        switchActiveView("beginner-guide");
      } else if (tool === "livros") {
        openLibraryView("livros", "menu");
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  document.querySelectorAll("[data-back-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchActiveView("menu");
    });
  });

  // Calculadoras abrem pelo Menu ou pelo carrossel do Insights: volta para onde veio
  document.getElementById("btn-back-from-calculators")?.addEventListener("click", () => {
    switchActiveView(state.calcReturnView || "menu");
  });

  document.getElementById("btn-open-all-news-home")?.addEventListener("click", () => {
    state.newsReturnView = "home";
    state.newsSourceFilter = "TODAS";
    document.querySelectorAll("#news-source-pills .tab-pill").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-news-source") === "TODAS");
    });
    renderNewsListsUI();
    switchActiveView("latest-news");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  document.getElementById("btn-back-from-latest-news")?.addEventListener("click", () => {
    switchActiveView(state.newsReturnView || "menu");
  });

  document.getElementById("btn-refresh-news")?.addEventListener("click", () => {
    renderNewsAndSearch(true);
  });

  document.querySelectorAll("#news-source-pills [data-news-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.newsSourceFilter = btn.getAttribute("data-news-source");
      document.querySelectorAll("#news-source-pills .tab-pill").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-news-source") === state.newsSourceFilter);
      });
      renderNewsListsUI();
    });
  });

  document.querySelectorAll("[data-open-calc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openCalculatorDetail(btn.getAttribute("data-open-calc"));
    });
  });

  document.getElementById("btn-back-from-calc-detail")?.addEventListener("click", () => {
    switchActiveView("calculators");
  });

  document.querySelectorAll("[data-pm-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-pm-mode]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.pmCalcMode = btn.getAttribute("data-pm-mode");
      document.getElementById("pm-group-monthly").classList.toggle("hidden", state.pmCalcMode !== "tempo");
      document.getElementById("pm-group-years").classList.toggle("hidden", state.pmCalcMode !== "valor");
      document.getElementById("pm-result-card").classList.add("hidden");
    });
  });

  document.getElementById("btn-calc-pm")?.addEventListener("click", calculatePrimeiroMilhao);
  document.getElementById("btn-clear-pm")?.addEventListener("click", () => {
    document.getElementById("pm-initial").value = "0,00";
    document.getElementById("pm-rate").value = "0.0";
    document.getElementById("pm-monthly").value = "0,00";
    document.getElementById("pm-years").value = "10";
    document.getElementById("pm-result-card").classList.add("hidden");
  });

  document.getElementById("btn-calc-js")?.addEventListener("click", calculateJurosSimples);
  document.getElementById("btn-clear-js")?.addEventListener("click", () => {
    document.getElementById("js-initial").value = "0,00";
    document.getElementById("js-rate").value = "0.0";
    document.getElementById("js-time").value = "12";
    document.getElementById("js-result-card").classList.add("hidden");
  });

  document.getElementById("btn-calc-jc")?.addEventListener("click", calculateJurosCompostos);
  document.getElementById("btn-clear-jc")?.addEventListener("click", () => {
    document.getElementById("jc-initial").value = "0,00";
    document.getElementById("jc-monthly").value = "0,00";
    document.getElementById("jc-rate").value = "0.0";
    document.getElementById("jc-time").value = "10";
    document.getElementById("jc-result-card").classList.add("hidden");
  });

  document.querySelectorAll("[data-pct-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-pct-mode]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.pctCalcMode = btn.getAttribute("data-pct-mode");

      if (state.pctCalcMode === "of") {
        document.getElementById("pct-label-a").textContent = "Porcentagem (%)";
        document.getElementById("pct-prefix-a").textContent = "%";
        document.getElementById("pct-val-a").value = "0.0";
        document.getElementById("pct-label-b").textContent = "Sobre o valor";
        document.getElementById("pct-val-b").value = "0,00";
      } else {
        document.getElementById("pct-label-a").textContent = "Valor inicial";
        document.getElementById("pct-prefix-a").textContent = "R$";
        document.getElementById("pct-val-a").value = "0,00";
        document.getElementById("pct-label-b").textContent = "Valor final";
        document.getElementById("pct-val-b").value = "0,00";
      }
      document.getElementById("pct-result-card").classList.add("hidden");
    });
  });

  document.getElementById("btn-calc-pct")?.addEventListener("click", calculatePorcentagem);
  document.getElementById("btn-clear-pct")?.addEventListener("click", () => {
    document.getElementById("pct-val-a").value = state.pctCalcMode === "of" ? "0.0" : "0,00";
    document.getElementById("pct-val-b").value = "0,00";
    document.getElementById("pct-result-card").classList.add("hidden");
  });

  document.querySelectorAll("#home-agenda-chips [data-agenda-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openDividendAgendaView(btn.getAttribute("data-agenda-cat"), "home");
    });
  });
  document.getElementById("btn-open-agenda-all")?.addEventListener("click", () => openDividendAgendaView("Ações", "home"));
  document.getElementById("btn-open-agenda-header")?.addEventListener("click", () => openDividendAgendaView("Ações", "home"));

  document.getElementById("btn-back-from-agenda")?.addEventListener("click", () => {
    switchActiveView(state.agendaReturnView || "home");
  });

  document.querySelectorAll("#agenda-category-pills [data-agenda-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.agendaCategory = btn.getAttribute("data-agenda-tab");
      renderDividendAgendaView();
    });
  });

  document.querySelectorAll("[data-agenda-datetype]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.agendaDateType = btn.getAttribute("data-agenda-datetype");
      renderDividendAgendaView();
    });
  });

  document.getElementById("btn-toggle-agenda-search")?.addEventListener("click", () => {
    const box = document.getElementById("agenda-search-box");
    box.classList.toggle("hidden");
    if (!box.classList.contains("hidden")) {
      document.getElementById("agenda-search-input")?.focus();
    }
  });

  document.getElementById("agenda-search-input")?.addEventListener("input", (e) => {
    state.agendaSearchQuery = e.target.value;
    renderDividendAgendaView();
  });

  document.getElementById("btn-agenda-prev-month")?.addEventListener("click", () => {
    state.agendaMonth -= 1;
    if (state.agendaMonth < 0) {
      state.agendaMonth = 11;
      state.agendaYear -= 1;
    }
    renderDividendAgendaView();
  });

  document.getElementById("btn-agenda-next-month")?.addEventListener("click", () => {
    state.agendaMonth += 1;
    if (state.agendaMonth > 11) {
      state.agendaMonth = 0;
      state.agendaYear += 1;
    }
    renderDividendAgendaView();
  });

  document.querySelectorAll("#carteira-tabs .tab-pill").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.getAttribute("data-tab");
      document.querySelectorAll("#carteira-tabs .tab-pill").forEach((b) => b.classList.remove("active"));
      tabBtn.classList.add("active");
      document.querySelectorAll(".tab-pane").forEach((pane) => pane.classList.remove("active"));
      document.getElementById(`tab-${target}`)?.classList.add("active");
      resizeVisibleCharts();
    });
  });


  const kpiTrack = document.getElementById("dark-kpi-track");
  const kpiDots = document.querySelectorAll("#dark-kpi-dots .kpi-dot");
  if (kpiTrack) {
    kpiTrack.addEventListener("scroll", () => {
      const slideWidth = kpiTrack.clientWidth || 1;
      const idx = Math.round(kpiTrack.scrollLeft / slideWidth);
      kpiDots.forEach((dot, i) => dot.classList.toggle("active", i === idx));
    });
    kpiDots.forEach((dot) => {
      dot.addEventListener("click", () => {
        const idx = Number(dot.getAttribute("data-kpi-slide")) || 0;
        kpiTrack.scrollTo({ left: idx * kpiTrack.clientWidth, behavior: "smooth" });
      });
    });
  }

  document.getElementById("evo-period-select")?.addEventListener("change", (e) => {
    state.evoPeriod = e.target.value;
    renderSummaryAndPositions();
  });
  document.getElementById("evo-type-select")?.addEventListener("change", (e) => {
    state.evoTypeFilter = e.target.value;
    renderSummaryAndPositions();
  });

  document.getElementById("donut-type-select")?.addEventListener("change", (e) => {
    state.donutTypeFilter = e.target.value;
    state.donutSelectedIndex = 0;
    renderSummaryAndPositions();
  });

  document.getElementById("btn-back-to-carteira")?.addEventListener("click", () => {
    switchActiveView("carteira");
  });

  document.getElementById("btn-add-from-category-list")?.addEventListener("click", () => {
    openAddAssetModal(state.selectedCategory);
  });

  document.querySelectorAll(".sort-col-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const field = btn.getAttribute("data-sort");
      if (state.categorySort.field === field) {
        state.categorySort.dir = state.categorySort.dir === "asc" ? "desc" : "asc";
      } else {
        state.categorySort.field = field;
        state.categorySort.dir = "desc";
      }
      renderCategoryAssetsView();
    });
  });

  document.querySelectorAll("[data-cat-shortcut]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetTab = btn.getAttribute("data-cat-shortcut");
      switchActiveView("carteira");
      document.querySelectorAll("#carteira-tabs .tab-pill").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-tab") === targetTab);
      });
      document.querySelectorAll(".tab-pane").forEach((pane) => {
        pane.classList.toggle("active", pane.id === `tab-${targetTab}`);
      });
      resizeVisibleCharts();
    });
  });

  document.getElementById("btn-back-from-detail")?.addEventListener("click", () => {
    switchActiveView(state.detailReturnView || "carteira");
  });

  document.querySelectorAll("#detail-subtabs .tab-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-dtab");
      document.querySelectorAll("#detail-subtabs .tab-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".detail-tab-pane").forEach((p) => p.classList.remove("active"));
      document.getElementById(`dtab-${target}`)?.classList.add("active");
      resizeVisibleCharts();
    });
  });

  document.querySelectorAll("[data-quote-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-quote-mode]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.detailQuoteMode = btn.getAttribute("data-quote-mode");
      renderAssetDetailView();
    });
  });

  document.querySelectorAll("#detail-period-pills .period-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#detail-period-pills .period-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.detailPeriod = btn.getAttribute("data-range");
      renderAssetDetailView();
    });
  });

  document.getElementById("toggle-real-return")?.addEventListener("change", (e) => {
    state.detailRealReturn = e.target.checked;
    renderAssetDetailView();
  });

  document.getElementById("btn-fav-asset")?.addEventListener("click", async () => {
    const t = state.selectedTickerDetail;
    if (!t) return;
    if (state.favorites.includes(t)) {
      state.favorites = state.favorites.filter((x) => x !== t);
      showToast(`${t} removido dos favoritos`);
    } else {
      state.favorites.push(t);
      showToast(`${t} adicionado aos favoritos`);
    }
    safeLocalSet(getStorageKey("favs"), JSON.stringify(state.favorites));
    // Atualiza o coração na hora; a nuvem sincroniza em segundo plano
    renderAssetDetailView();
    if (firebaseReady && db && state.user?.uid) {
      setDoc(doc(db, "users", state.user.uid), { favorites: state.favorites, updatedAt: serverTimestamp() }, { merge: true }).catch((e) => {
        console.error("Erro ao sincronizar favoritos:", e);
        showToast("Favorito salvo só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      });
    }
  });

  document.getElementById("btn-toggle-privacy").addEventListener("click", () => {
    applyPrivacyMode(!state.privacyHidden);
    safeLocalSet("investe_privacy_hidden", state.privacyHidden ? "1" : "0");
  });
  // Modo privacidade lembrado entre sessões
  applyPrivacyMode(localStorage.getItem("investe_privacy_hidden") === "1");

  document.getElementById("portfolio-select").addEventListener("change", (e) => {
    selectPortfolio(e.target.value);
  });

  // Botões gerados dinamicamente (delegação: um único listener, sem onclick inline)
  document.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-delete-tx]");
    if (delBtn) {
      deleteTransactionById(delBtn.getAttribute("data-delete-tx"));
      return;
    }
    const selBtn = e.target.closest("[data-select-portfolio]");
    if (selBtn) {
      selectPortfolio(selBtn.getAttribute("data-select-portfolio"));
    }
  });

  // Fecha janelas tocando fora delas ou com a tecla Esc
  ["add-asset-modal", "ranking-modal"].forEach((id) => {
    document.getElementById(id)?.addEventListener("click", (e) => {
      if (e.target.id === id) e.target.classList.add("hidden");
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    ["add-asset-modal", "insights-report-modal", "ranking-modal", "indicator-info-modal"].forEach((id) => {
      document.getElementById(id)?.classList.add("hidden");
    });
  });

  document.getElementById("btn-refresh-quotes").addEventListener("click", () => refreshLiveQuotes(true));

  document.querySelectorAll("[data-ranking-class]").forEach((row) => {
    row.addEventListener("click", () => openRankingsHub(row.getAttribute("data-ranking-class"), "home"));
  });
  document.getElementById("btn-home-all-rankings")?.addEventListener("click", () => {
    openRankingsHub("acoes", "home");
  });
  document.getElementById("btn-back-from-rankings")?.addEventListener("click", () => {
    switchActiveView(state.rankingReturnView || "home");
  });
  document.querySelectorAll("#rankings-class-pills [data-rclass]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.rankingClass = btn.getAttribute("data-rclass");
      renderRankingsHubView();
    });
  });
  document.getElementById("btn-back-from-ranking-detail")?.addEventListener("click", () => {
    switchActiveView("rankings");
  });
  document.getElementById("ranking-sector-select")?.addEventListener("change", (e) => {
    state.rankingSectorFilter = e.target.value;
    renderRankingDetailView();
  });
  document.getElementById("btn-toggle-ranking-columns")?.addEventListener("click", () => {
    document.getElementById("ranking-columns-drawer")?.classList.toggle("hidden");
  });
  document.getElementById("ranking-search-input")?.addEventListener("input", (e) => {
    state.rankingSearchQuery = e.target.value;
    renderRankingDetailView();
  });
  document.getElementById("btn-reset-ranking-filters")?.addEventListener("click", () => {
    openRankingDetailView(state.activeRankingKey);
  });
  document.getElementById("btn-close-ranking-modal")?.addEventListener("click", () => {
    document.getElementById("ranking-modal").classList.add("hidden");
  });

  document.getElementById("btn-open-add-modal").addEventListener("click", () => openAddAssetModal());
  document.getElementById("btn-add-from-carteira").addEventListener("click", () => openAddAssetModal());
  document.getElementById("btn-close-add-modal").addEventListener("click", closeAddAssetModal);

  // Tipo "BDRs" existe no catálogo, mas não estava na lista do formulário: ao escolher um BDR
  // na sugestão o campo ficava vazio e a ordem era salva sem tipo.
  const assetTypeSelect = document.getElementById("asset-type");
  if (assetTypeSelect && !assetTypeSelect.querySelector('option[value="BDRs"]')) {
    const opt = document.createElement("option");
    opt.value = "BDRs";
    opt.textContent = "BDRs";
    assetTypeSelect.appendChild(opt);
  }

  document.querySelectorAll("[data-op]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setOperationType(btn.getAttribute("data-op"));
      recalculateModalTotals(false);
    });
  });

  const tickerInput = document.getElementById("asset-ticker");
  const suggestionsBox = document.getElementById("ticker-suggestions");

  tickerInput.addEventListener("input", () => {
    const q = tickerInput.value.trim().toUpperCase();
    // Catálogo + lista completa da B3 (a lista chega em segundo plano na primeira vez)
    if (!b3List.items.length) ensureB3TickerList().then((ok) => ok && tickerInput.value.trim() && tickerInput.dispatchEvent(new Event("input")));
    const matches = q ? searchAssets(q, { limit: 6 }) : [];

    if (matches.length === 0 || !q) {
      suggestionsBox.classList.add("hidden");
      return;
    }

    suggestionsBox.innerHTML = matches
      .map(
        (m) => `
        <div class="suggestion-item" data-pick-ticker="${escapeHtml(m.ticker)}" data-pick-type="${escapeHtml(m.type)}">
          <span><strong>${escapeHtml(m.ticker)}</strong> • ${escapeHtml(m.name)}</span>
          <span class="muted-sub">${escapeHtml(m.type)}</span>
        </div>`
      )
      .join("");
    suggestionsBox.classList.remove("hidden");

    suggestionsBox.querySelectorAll(".suggestion-item").forEach((item) => {
      // mousedown dispara antes do blur do campo: evita buscar o preço duas vezes
      item.addEventListener("mousedown", (ev) => ev.preventDefault());
      item.addEventListener("click", () => {
        tickerInput.value = item.getAttribute("data-pick-ticker");
        document.getElementById("asset-type").value = item.getAttribute("data-pick-type");
        suggestionsBox.classList.add("hidden");
        syncAssetModalCurrencyLabels();
        handleTickerOrDateChange();
      });
    });
  });

  tickerInput.addEventListener("blur", () => {
    setTimeout(() => suggestionsBox.classList.add("hidden"), 180);
    // Se o ticker é conhecido (catálogo ou lista da B3), ajusta o tipo automaticamente
    const typed = tickerInput.value.trim().toUpperCase();
    const known = ASSET_CATALOG.find((a) => a.ticker === typed) || b3List.byTicker.get(typed);
    if (known && document.querySelector(`#asset-type option[value="${CSS.escape(known.type)}"]`)) {
      document.getElementById("asset-type").value = known.type;
      syncAssetModalCurrencyLabels();
    }
    handleTickerOrDateChange();
  });

  document.getElementById("asset-date").addEventListener("change", handleTickerOrDateChange);
  document.getElementById("asset-type").addEventListener("change", () => {
    syncAssetModalCurrencyLabels();
    recalculateModalTotals(true);
  });
  document.getElementById("asset-qty").addEventListener("input", () => recalculateModalTotals(true));
  document.getElementById("asset-price").addEventListener("input", () => recalculateModalTotals(true));
  document.getElementById("asset-costs").addEventListener("input", () => recalculateModalTotals(false));

  document.getElementById("add-asset-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const ticker = document.getElementById("asset-ticker").value.trim().toUpperCase();
    const type = document.getElementById("asset-type").value;
    const date = document.getElementById("asset-date").value;
    const qty = parseFloat(document.getElementById("asset-qty").value) || 0;
    const price = parseFloat(document.getElementById("asset-price").value) || 0;
    const costs = parseFloat(document.getElementById("asset-costs").value) || 0;

    if (!ticker || !/^[A-Z0-9.+\-]{1,20}$/.test(ticker)) {
      showToast("Informe um ticker válido (ex.: PETR4, MXRF11, AAPL).");
      return;
    }
    if (!type) {
      showToast("Escolha o tipo de ativo.");
      return;
    }
    if (!date || date > localISODate()) {
      showToast("Informe uma data válida (não pode ser no futuro).");
      return;
    }
    if (qty <= 0 || price <= 0 || costs < 0) {
      showToast("Preencha quantidade e preço válidos.");
      return;
    }

    // Venda: não permite vender mais do que você tinha na data da venda
    if (state.operationType === "venda") {
      const heldAtDate = getHeldQty(ticker, date);
      if (heldAtDate <= 0) {
        showToast(`Você não possui ${ticker} nesta carteira na data ${fmtShortDateBR(date)}.`);
        return;
      }
      if (qty > heldAtDate + 1e-9) {
        showToast(`Quantidade maior que a posição (${fmtQty(heldAtDate)} em ${fmtShortDateBR(date)}).`);
        return;
      }
    }

    // Tesouro: preço por título muito abaixo do oficial = quantidade lançada como "1 = valor investido"
    if (isTesouroTicker(ticker)) {
      const pu = state.liveQuotes[tesouroOfficialTicker(ticker)]?.price;
      if (pu > 0 && price < pu * 0.5) {
        const suggested = Math.round(((qty * price) / pu) * 100) / 100;
        const ok = window.confirm(
          `No Tesouro, a quantidade é em títulos, não em reais. Um título de ${ticker} custa cerca de ${fmtBRL(pu)}.\n\n` +
          `Para ${fmtBRL(qty * price)} investidos, a quantidade fica perto de ${fmtQty(suggested)} título(s). ` +
          `Confira na sua corretora.\n\nSalvar mesmo assim com ${fmtQty(qty)} a ${fmtBRL(price)}?`
        );
        if (!ok) return;
      }
    }

    const tx = { op: state.operationType, type, ticker, date, qty, price, costs };
    // Ativos em dólar guardam o câmbio do momento para o custo em R$ ficar fiel
    if (isUsdType(type)) tx.fxRate = state.dollar.price;

    await saveTransaction(tx);

    closeAddAssetModal();
    showToast(`${state.operationType === "compra" ? "Compra" : "Venda"} de ${ticker} registrada!`);
    refreshQuotesIfStale(); // busca a cotação do ativo novo se ainda não tiver
  });

  document.getElementById("btn-save-metas").addEventListener("click", async () => {
    const newGoals = { ...state.allocationGoals };
    document.querySelectorAll(".meta-pct-input").forEach((inp) => {
      const cls = inp.getAttribute("data-meta-class");
      newGoals[cls] = Math.min(100, Math.max(0, Number(inp.value) || 0));
    });
    const totalPct = Object.keys(DEFAULT_GOALS).reduce((acc, k) => acc + (Number(newGoals[k]) || 0), 0);
    if (Math.abs(totalPct - 100) > 0.01) {
      showToast(`A soma das metas precisa ser 100% (está em ${String(Math.round(totalPct * 100) / 100).replace(".", ",")}%).`);
      return;
    }
    state.allocationGoals = newGoals;
    safeLocalSet(getStorageKey("goals"), JSON.stringify(state.allocationGoals));
    if (firebaseReady && db && state.user?.uid) {
      setDoc(doc(db, "users", state.user.uid), { allocationGoals: state.allocationGoals, updatedAt: serverTimestamp() }, { merge: true }).catch((e) => {
        console.error("Erro ao salvar metas:", e);
        showToast("Metas salvas só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      });
    }
    renderAll();
    showToast("Metas de alocação salvas!");
  });

  document.getElementById("btn-create-portfolio").addEventListener("click", async () => {
    const inp = document.getElementById("new-portfolio-name");
    const name = inp.value.trim().toUpperCase().slice(0, 30);
    if (!name) {
      showToast("Digite um nome para a carteira.");
      return;
    }
    if (state.portfolios.some((p) => p.name === name)) {
      showToast(`Já existe uma carteira chamada ${name}.`);
      return;
    }
    const newId = `cart_${Date.now()}`;
    state.portfolios.push({ id: newId, name });
    state.activePortfolioId = newId;
    inp.value = "";
    safeLocalSet(getStorageKey("portfolios"), JSON.stringify(state.portfolios));
    safeLocalSet(getStorageKey("active_pid"), newId);
    if (firebaseReady && db && state.user?.uid) {
      // Sem await: sem internet, o botão não fica travado esperando o servidor
      setDoc(doc(db, "users", state.user.uid), { portfolios: state.portfolios, activePortfolioId: newId, updatedAt: serverTimestamp() }, { merge: true }).catch((e) => {
        console.error("Erro ao criar carteira na nuvem:", e);
        showToast("Carteira salva só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      });
    }
    await loadPortfolioTransactions();
    renderAll();
    showToast(`Carteira ${name} criada!`);
  });

  document.getElementById("global-search-input").addEventListener("input", (e) => {
    renderSearchResults(e.target.value);
  });
}

function hydrateCachedSessionInstant() {
  try {
    if (localStorage.getItem("investe_logged_in") !== "1") return;
    const lastUid = localStorage.getItem("investe_last_uid");
    if (!lastUid) return;

    state.user = {
      uid: lastUid,
      email: localStorage.getItem("investe_last_email") || ""
    };

    applyCachedUserData();
    state.transactions = readLocalJSON(getStorageKey(`tx_${state.activePortfolioId}`), []);

    document.getElementById("auth-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    loadInsightsPreferences();
    syncProfileUI();
    renderAll();
  } catch (e) {
    console.warn("Não foi possível restaurar a sessão em cache:", e);
  }
}

// Ao voltar para o app: só atualiza as cotações (os listeners do Firestore já estão ativos;
// antes eles eram recriados a cada troca de aba, gerando leituras repetidas)
let lastVisibleRefresh = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !state.user?.uid) return;
  if (firebaseReady && db && !unsubscribeUserDoc) loadUserData();
  // Ao voltar para o app: mantém a última atualização; só busca se ela tem mais de 15 min
  lastVisibleRefresh = Date.now();
  refreshQuotesIfStale();
});
// (a atualização automática a cada 15 min fica em scheduleNextQuotesRefresh)

// Versão do app.js em uso (mostrada no fim do Menu) — trocar junto com o CACHE_NAME do sw.js
const APP_VERSION = "v35 · notícias da carteira";

async function bootApp() {
  const versionEl = document.getElementById("app-version-label");
  if (versionEl) versionEl.textContent = `Versão ${APP_VERSION}`;
  loadInsightsPreferences();
  initEventListeners();
  initInsightsEngine();
  hydrateQuotesSnapshot(); // abre com a última atualização real (antes: preços fixos do catálogo)
  setTimeout(() => ensureB3TickerList(), 4000); // lista completa da B3 para busca (1x por semana)
  hydrateCachedSessionInstant();
  renderQuotesUpdatedLabel();
  renderNewsAndSearch();
  if (state.user?.uid) {
    // Sessão em cache: atualiza se a última atualização tem mais de 15 min (ou falta algum ativo)
    lastVisibleRefresh = Date.now();
    refreshQuotesIfStale();
  } else {
    fetchMacroRates();
    fetchMarketIndicesData();
  }

  if (firebaseReady && auth) {
    getRedirectResult(auth).catch((err) => {
      console.warn("Redirect auth status:", err);
    });

    onAuthStateChanged(auth, async (user) => {
      if (user) {
        const switchedAccount = state.user?.uid && state.user.uid !== user.uid;
        if (switchedAccount) {
          stopCloudListeners();
          resetUserState();
        }
        state.user = user;
        try {
          localStorage.setItem("investe_logged_in", "1");
          localStorage.setItem("investe_last_uid", user.uid);
          if (user.email) localStorage.setItem("investe_last_email", user.email);
        } catch (e) {}
        document.documentElement.classList.add("is-authenticated");
        // Preferências de insights são por usuário (antes ficavam presas em "guest")
        loadInsightsPreferences();

        if (user.displayName && state.profile.name === "Investidor") {
          state.profile.name = user.displayName.split(" ")[0];
        }
        if (user.photoURL && !state.profile.photo) {
          state.profile.photo = user.photoURL;
        }
        document.getElementById("auth-screen").classList.add("hidden");
        document.getElementById("app-shell").classList.remove("hidden");
        await loadUserData();
        lastVisibleRefresh = Date.now();
        await refreshQuotesIfStale();
      } else {
        stopCloudListeners();
        state.user = null;
        resetUserState();
        renderAll();
        try {
          localStorage.removeItem("investe_logged_in");
          localStorage.removeItem("investe_last_uid");
          localStorage.removeItem("investe_last_email");
        } catch (e) {}
        document.documentElement.classList.remove("is-authenticated");
        document.getElementById("app-shell").classList.add("hidden");
        const lbl = document.getElementById("btn-google-login-label");
        if (lbl) lbl.textContent = "Entrar com o Google";
        document.getElementById("auth-screen").classList.remove("hidden");
      }
    });
  }
}

// bootApp() agora é chamado no FIM do arquivo: antes rodava aqui, antes de
// MARKET_INDICES_CATALOG / DEFAULT_TARGET_PRICES existirem, e a primeira carga dos índices falhava.


/* =====================================================================
   ENGINE DE INSIGHTS, MERCADO (BRASIL / EUA), PREÇO ALVO & PUSH CELULAR
   ===================================================================== */
const MARKET_INDICES_CATALOG = {
  IBOV: {
    key: "IBOV",
    code: "IBOV",
    name: "Ibovespa",
    region: "BR",
    countryLabel: "Brasil",
    yahooSymbol: "^BVSP",
    points: 176573,
    changePct: -0.13,
    open: 176802,
    prevClose: 176802,
    high: 177410,
    low: 175890,
    series: {
      "1D": [176802, 176350, 176690, 176420, 176910, 177180, 177050, 177120, 177090, 177280, 176950, 177040, 176720, 176450, 176310, 176520, 177390, 176573],
      "7D": [174920, 175410, 175180, 176090, 176440, 176802, 176573],
      "1M": [171200, 172450, 173100, 172800, 174500, 175200, 176100, 176573],
      "12M": [148500, 151200, 154800, 153900, 158400, 161200, 164900, 168300, 170100, 172800, 175400, 176573]
    }
  },
  IFIX: {
    key: "IFIX",
    code: "IFIX",
    name: "Índice de Fundos Imobiliários",
    region: "BR",
    countryLabel: "Brasil",
    yahooSymbol: "IFIX.SA",
    points: 3664,
    changePct: 2.38,
    open: 3579,
    prevClose: 3579,
    high: 3668,
    low: 3578,
    series: {
      "1D": [3579, 3592, 3604, 3612, 3625, 3630, 3638, 3645, 3651, 3658, 3662, 3664],
      "7D": [3540, 3552, 3561, 3570, 3575, 3579, 3664],
      "1M": [3495, 3510, 3528, 3542, 3555, 3568, 3579, 3664],
      "12M": [3290, 3315, 3340, 3375, 3410, 3445, 3480, 3510, 3535, 3560, 3579, 3664]
    }
  },
  IDIV: {
    key: "IDIV",
    code: "IDIV",
    name: "Índice de Dividendos",
    region: "BR",
    countryLabel: "Brasil",
    yahooSymbol: "IDIV.SA",
    points: 10842,
    changePct: 0.44,
    open: 10795,
    prevClose: 10795,
    high: 10876,
    low: 10760,
    series: {
      "1D": [10795, 10782, 10815, 10770, 10785, 10802, 10790, 10818, 10805, 10792, 10765, 10798, 10842],
      "7D": [10680, 10710, 10735, 10720, 10760, 10795, 10842],
      "1M": [10420, 10490, 10560, 10610, 10690, 10740, 10795, 10842],
      "12M": [9180, 9320, 9490, 9650, 9820, 9980, 10150, 10310, 10480, 10640, 10795, 10842]
    }
  },
  SMLL: {
    key: "SMLL",
    code: "SMLL",
    name: "Índice Small Caps",
    region: "BR",
    countryLabel: "Brasil",
    yahooSymbol: "SMLL.SA",
    points: 2318,
    changePct: -0.32,
    open: 2325,
    prevClose: 2325,
    high: 2339,
    low: 2309,
    series: {
      "1D": [2325, 2318, 2322, 2334, 2326, 2319, 2315, 2317, 2312, 2309, 2313, 2318],
      "7D": [2350, 2342, 2338, 2331, 2329, 2325, 2318],
      "1M": [2390, 2375, 2360, 2352, 2344, 2335, 2325, 2318],
      "12M": [2110, 2145, 2180, 2210, 2240, 2265, 2290, 2310, 2335, 2340, 2325, 2318]
    }
  },
  IBRX100: {
    key: "IBRX100",
    code: "IBrX 100",
    name: "Índice Brasil 100",
    region: "BR",
    countryLabel: "Brasil",
    yahooSymbol: "IBXX.SA",
    points: 74910,
    changePct: 0.19,
    open: 74768,
    prevClose: 74768,
    high: 75120,
    low: 74590,
    series: {
      "1D": [74768, 74740, 74810, 74690, 74730, 74790, 74760, 74785, 74720, 74680, 74610, 74780, 74910],
      "7D": [74120, 74280, 74410, 74520, 74640, 74768, 74910],
      "1M": [72850, 73190, 73540, 73890, 74120, 74450, 74768, 74910],
      "12M": [63200, 64500, 65800, 66900, 68100, 69400, 70600, 71800, 72900, 73800, 74768, 74910]
    }
  },
  SP500: {
    key: "SP500",
    code: "S&P 500",
    name: "Standard & Poor's 500",
    region: "US",
    countryLabel: "EUA",
    yahooSymbol: "^GSPC",
    points: 7297,
    changePct: 1.60,
    open: 7182,
    prevClose: 7182,
    high: 7312,
    low: 7175,
    series: {
      "1D": [7182, 7198, 7225, 7205, 7215, 7248, 7235, 7265, 7280, 7272, 7255, 7245, 7210, 7268, 7297],
      "7D": [7090, 7115, 7132, 7158, 7170, 7182, 7297],
      "1M": [6940, 6995, 7040, 7085, 7120, 7155, 7182, 7297],
      "12M": [5890, 6020, 6150, 6280, 6410, 6540, 6690, 6820, 6950, 7080, 7182, 7297]
    }
  },
  NDX: {
    key: "NDX",
    code: "Nasdaq 100",
    name: "Nasdaq 100 Index",
    region: "US",
    countryLabel: "EUA",
    yahooSymbol: "^NDX",
    points: 25410,
    changePct: 1.94,
    open: 24926,
    prevClose: 24926,
    high: 25480,
    low: 24890,
    series: {
      "1D": [24926, 24980, 25040, 25010, 25120, 25190, 25240, 25310, 25360, 25340, 25390, 25410],
      "7D": [24450, 24580, 24690, 24780, 24850, 24926, 25410],
      "1M": [23890, 24120, 24310, 24490, 24680, 24810, 24926, 25410],
      "12M": [20120, 20680, 21240, 21790, 22310, 22890, 23410, 23950, 24420, 24710, 24926, 25410]
    }
  },
  DJI: {
    key: "DJI",
    code: "Dow Jones",
    name: "Dow Jones Industrial Average",
    region: "US",
    countryLabel: "EUA",
    yahooSymbol: "^DJI",
    points: 48620,
    changePct: -0.24,
    open: 48737,
    prevClose: 48737,
    high: 48810,
    low: 48540,
    series: {
      "1D": [48737, 48715, 48750, 48705, 48690, 48660, 48640, 48610, 48580, 48595, 48610, 48620],
      "7D": [48890, 48840, 48810, 48785, 48760, 48737, 48620],
      "1M": [48120, 48290, 48410, 48540, 48650, 48710, 48737, 48620],
      "12M": [42800, 43450, 44120, 44780, 45410, 46050, 46690, 47320, 47950, 48410, 48737, 48620]
    }
  },
  RUT: {
    key: "RUT",
    code: "Russell 2000",
    name: "Russell 2000 Small Caps",
    region: "US",
    countryLabel: "EUA",
    yahooSymbol: "^RUT",
    points: 2485,
    changePct: 0.88,
    open: 2463,
    prevClose: 2463,
    high: 2494,
    low: 2458,
    series: {
      "1D": [2463, 2459, 2466, 2472, 2468, 2475, 2479, 2482, 2478, 2486, 2483, 2485],
      "7D": [2415, 2426, 2435, 2444, 2452, 2463, 2485],
      "1M": [2370, 2388, 2405, 2422, 2438, 2451, 2463, 2485],
      "12M": [2080, 2120, 2165, 2210, 2255, 2295, 2340, 2385, 2420, 2445, 2463, 2485]
    }
  }
};

const DEFAULT_TARGET_PRICES = {
  ITSA4: 16.50,
  BMGB4: 4.25,
  UGPA3: 19.80,
  WEGE3: 58.00,
  PETR3: 54.00,
  PETR4: 44.50,
  BBAS3: 32.80,
  ITUB4: 48.00,
  VALE3: 72.00,
  TAEE11: 37.50,
  CXSE3: 23.40,
  ISAE4: 27.90,
  ALOS3: 33.50,
  KNCR11: 106.00,
  MXRF11: 9.45,
  HGLG11: 168.00,
  XPML11: 116.50,
  IVVB11: 395.00,
  AAPL: 255.00,
  MSFT: 470.00,
  NVDA: 162.00,
  SGOV: 100.60
};

function loadInsightsPreferences() {
  try {
    const rawPrefs = localStorage.getItem(getStorageKey("insights_prefs"));
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs);
      state.insightsPrefs = {
        ...state.insightsPrefs,
        ...parsed,
        indexAlerts: {
          ...state.insightsPrefs.indexAlerts,
          ...(parsed.indexAlerts || {})
        }
      };
    }
    const rawTargets = localStorage.getItem(getStorageKey("insights_targets"));
    if (rawTargets) {
      state.customTargetPrices = JSON.parse(rawTargets) || {};
    }
    const rawNotified = localStorage.getItem(getStorageKey("insights_notified"));
    if (rawNotified) {
      state.lastNotifiedState = {
        ...state.lastNotifiedState,
        ...JSON.parse(rawNotified)
      };
    }
  } catch (e) {}
}

function saveInsightsPreferences() {
  try {
    localStorage.setItem(getStorageKey("insights_prefs"), JSON.stringify(state.insightsPrefs));
    localStorage.setItem(getStorageKey("insights_targets"), JSON.stringify(state.customTargetPrices));
    localStorage.setItem(getStorageKey("insights_notified"), JSON.stringify(state.lastNotifiedState));
  } catch (e) {}
}

function fmtIndexNumber(val) {
  return Math.round(Number(val || 0)).toLocaleString("pt-BR");
}

function buildSparklineSvg(values, isPositive, height = 42, showDashedRef = false) {
  const pts = Array.isArray(values) && values.length > 1 ? values : [100, 100];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const w = 180;
  const padTop = showDashedRef ? 14 : 6;
  const padBot = 6;
  const usableH = height - padTop - padBot;

  const coords = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * w;
    const y = padTop + usableH - ((v - min) / span) * usableH;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  const linePath = coords.map((p, idx) => `${idx === 0 ? "M" : "L"}${p[0]},${p[1]}`).join(" ");
  const areaPath = `${linePath} L${w},${height} L0,${height} Z`;

  const strokeColor = isPositive ? "#52b788" : "#e06377";
  const fillColor = isPositive ? "rgba(82, 183, 136, 0.14)" : "rgba(224, 99, 119, 0.14)";
  const refY = coords[0][1];
  const dashedLine = showDashedRef
    ? `<line x1="0" y1="${refY}" x2="${w}" y2="${refY}" stroke="#9ca3af" stroke-width="1.3" stroke-dasharray="4 4" />`
    : "";

  return `<svg viewBox="0 0 ${w} ${height}" preserveAspectRatio="none">
    <path d="${areaPath}" fill="${fillColor}"></path>
    ${dashedLine}
    <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>
  </svg>`;
}

// Símbolos dos índices na brapi (o Yahoo via proxy, usado antes, está fora do ar e os índices ficavam com números fixos)
const INDEX_BRAPI_SYMBOLS = {
  IBOV: "^BVSP",
  IFIX: "IFIX",
  IDIV: "IDIV",
  SMLL: "SMLL",
  IBRX100: "IBXX",
  SP500: "^GSPC",
  NDX: "^NDX",
  DJI: "^DJI",
  RUT: "^RUT"
};

async function fetchIndicesFromBrapi(keys) {
  const done = new Set();
  const symToKey = {};
  keys.forEach((k) => {
    const s = INDEX_BRAPI_SYMBOLS[k];
    if (s) symToKey[s.toUpperCase()] = k;
  });
  const symbols = Object.keys(symToKey);
  // Com o servidor de dados os índices vêm do Yahoo (1 ano completo); a brapi fica como reserva
  if (!symbols.length || hasDataProxy()) return done;
  const keyOf = (sym) => symToKey[String(sym || "").toUpperCase()] || symToKey[String(sym || "").toUpperCase().replace(/\.SA$/, "")];

  // brapi grátis: um índice por requisição e no máximo 3 meses de histórico
  const dailyResults = [];
  for (const s of symbols) {
    const j = await brapiFetch(`/quote/${encodeURIComponent(s)}`, { range: "3mo", interval: "1d" }, 10000);
    if (j?.results?.[0]) dailyResults.push(j.results[0]);
  }
  for (const r of dailyResults) {
    const k = keyOf(r.symbol);
    const item = MARKET_INDICES_CATALOG[k];
    if (!item || !(r.regularMarketPrice > 0)) continue;
    const prev = r.regularMarketPreviousClose > 0 ? r.regularMarketPreviousClose : item.prevClose;
    item.points = r.regularMarketPrice;
    item.prevClose = prev;
    item.changePct = Number(
      (typeof r.regularMarketChangePercent === "number" ? r.regularMarketChangePercent : ((r.regularMarketPrice - prev) / prev) * 100).toFixed(2)
    );
    item.open = r.regularMarketOpen > 0 ? r.regularMarketOpen : item.open;
    item.high = r.regularMarketDayHigh > 0 ? r.regularMarketDayHigh : r.regularMarketPrice;
    item.low = r.regularMarketDayLow > 0 ? r.regularMarketDayLow : r.regularMarketPrice;
    item.isLive = true;
    const closes = (r.historicalDataPrice || [])
      .filter((h) => h.close > 0)
      .sort((a, b) => a.date - b.date)
      .map((h) => h.close);
    if (closes.length >= 5) {
      item.series["7D"] = closes.slice(-7);
      item.series["1M"] = closes.slice(-22);
      // 12M só com 1 ano de histórico (a brapi grátis dá 3 meses: aí o gráfico de 12M fica com a referência)
      if (closes.length >= 200) {
        const monthly = closes.filter((_, i) => i % 21 === 0);
        if (monthly[monthly.length - 1] !== closes[closes.length - 1]) monthly.push(closes[closes.length - 1]);
        item.series["12M"] = monthly;
      }
    }
    done.add(k);
  }

  // (intradiário de 15 min é pago na brapi: o gráfico "1D" só fica real com o servidor de dados)
  return done;
}

async function fetchMarketIndicesData() {
  const allKeys = Object.keys(MARKET_INDICES_CATALOG);
  const fromBrapi = await fetchIndicesFromBrapi(allKeys).catch(() => new Set());
  const keys = allKeys.filter((k) => !fromBrapi.has(k));
  const cleanSeries = (result) =>
    (result?.indicators?.quote?.[0]?.close || []).filter((n) => typeof n === "number" && n > 0);

  await Promise.allSettled(
    keys.map(async (k) => {
      const item = MARKET_INDICES_CATALOG[k];
      try {
        // Diário (1 ano) e intradiário (hoje) em paralelo
        const [daily, intraday] = await Promise.all([
          fetchYahooChart(item.yahooSymbol, "interval=1d&range=1y"),
          fetchYahooChart(item.yahooSymbol, "interval=15m&range=1d")
        ]);

        const meta = intraday?.meta || daily?.meta;
        if (meta && typeof meta.regularMarketPrice === "number" && meta.regularMarketPrice > 0) {
          // previousClose = fechamento de ontem (chartPreviousClose do gráfico de 1 ano é de 1 ano atrás)
          const prev = intraday?.meta?.chartPreviousClose || meta.previousClose || item.prevClose;
          const pct = prev > 0 ? ((meta.regularMarketPrice - prev) / prev) * 100 : item.changePct;
          item.points = meta.regularMarketPrice;
          item.prevClose = prev;
          item.changePct = Number(pct.toFixed(2));
          item.high = meta.regularMarketDayHigh || meta.regularMarketPrice;
          item.low = meta.regularMarketDayLow || meta.regularMarketPrice;
          item.marketTime = meta.regularMarketTime || item.marketTime || null; // hora da cotação (painel Mercado)
          item.isLive = true;
        }

        const intradayCloses = cleanSeries(intraday);
        if (intradayCloses.length >= 2) {
          item.series["1D"] = intradayCloses;
          const opens = (intraday?.indicators?.quote?.[0]?.open || []).filter((n) => typeof n === "number" && n > 0);
          item.open = opens[0] || item.open;
        }

        const dailyCloses = cleanSeries(daily);
        if (dailyCloses.length >= 5) {
          item.series["7D"] = dailyCloses.slice(-7);
          item.series["1M"] = dailyCloses.slice(-22);
          // 12M: um ponto a cada ~21 pregões + o último
          const monthly = dailyCloses.filter((_, i) => i % 21 === 0);
          if (monthly[monthly.length - 1] !== dailyCloses[dailyCloses.length - 1]) {
            monthly.push(dailyCloses[dailyCloses.length - 1]);
          }
          item.series["12M"] = monthly;
        }
      } catch (e) {}
    })
  );
}

function getTargetRowsData() {
  const positions = getConsolidatedPositions();
  const portfolioTickers = new Set(positions.map((p) => p.ticker));

  const baseTickers = TARGET_BASE_TICKERS;

  const allTickers = Array.from(new Set([...baseTickers, ...Array.from(portfolioTickers)]));

  return allTickers
    .map((ticker) => {
      const cat = ASSET_CATALOG.find((a) => a.ticker === ticker);
      if (!cat) return null;
      const currentPrice = getCurrentQuote(ticker).price || cat.price;
      // Só existe sinal quando VOCÊ define o preço-alvo. Os alvos fixos antigos (DEFAULT_TARGET_PRICES)
      // estavam desatualizados e, com a cotação real, geravam "Comprar/Vender" sem fundamento.
      const customTarget = state.customTargetPrices[ticker];
      const targetPrice = typeof customTarget === "number" && customTarget > 0 ? customTarget : null;

      const upsidePct = targetPrice && currentPrice > 0 ? ((targetPrice - currentPrice) / currentPrice) * 100 : 0;
      let signal = targetPrice ? "Manter" : "Definir alvo";
      let signalClass = "hold";
      if (targetPrice && upsidePct >= 8) {
        signal = "Comprar";
        signalClass = "buy";
      } else if (targetPrice && upsidePct <= -4) {
        signal = "Vender";
        signalClass = "sell";
      }

      return {
        ticker,
        name: cat.name,
        badge: cat.badge || ticker.slice(0, 4),
        color: cat.color || "#1e3a8a",
        currentPrice,
        targetPrice,
        upsidePct,
        signal,
        signalClass,
        type: cat.type,
        inPortfolio: portfolioTickers.has(ticker)
      };
    })
    .filter(Boolean)
    // Primeiro os que você definiu alvo, depois os da sua carteira
    .sort((a, b) => (b.targetPrice ? 1 : 0) - (a.targetPrice ? 1 : 0) || (b.inPortfolio ? 1 : 0) - (a.inPortfolio ? 1 : 0));
}

function renderInsightsHub() {
  renderToolsCarousel();
  syncInsightsTogglesUI();
  updatePushStatusBanner();

  // 1) Mini cards Mercado (IBOV, IFIX, IDIV)
  const miniGrid = document.getElementById("insights-mini-indices-grid");
  if (miniGrid) {
    const previewKeys = ["IBOV", "IFIX", "IDIV"];
    miniGrid.innerHTML = previewKeys
      .map((k) => {
        const idx = MARKET_INDICES_CATALOG[k];
        const isPos = idx.changePct >= 0;
        const arrow = isPos ? "▲" : "▼";
        const pctStr = `${arrow} ${Math.abs(idx.changePct).toFixed(2).replace(".", ",")}%`;
        return `
          <div class="ins-mini-idx-card" data-open-idx="${idx.key}" role="button" tabindex="0">
            <div class="ins-mini-idx-val">${fmtIndexNumber(idx.points)}</div>
            <div class="ins-mini-idx-chg ${isPos ? "pos" : "neg"}">${pctStr}</div>
            <div class="ins-mini-spark-wrap">${buildSparklineSvg(idx.series["1D"], isPos, 36, false)}</div>
          </div>`;
      })
      .join("");

    miniGrid.querySelectorAll("[data-open-idx]").forEach((card) => {
      card.addEventListener("click", () => {
        openIndexDetailView(card.getAttribute("data-open-idx"));
      });
    });
  }

  // 2) Preço alvo preview (top 3: ITSA4, BMGB4, UGPA3)
  const targetList = document.getElementById("insights-target-preview-list");
  if (targetList) {
    const rows = getTargetRowsData().slice(0, 3);
    targetList.innerHTML = rows.map((row) => renderTargetRowHTML(row)).join("");
    bindTargetRowEvents(targetList);
  }
}

function renderTargetRowHTML(row) {
  return `
    <div class="ins-target-row">
      <div class="ins-target-left" data-target-ticker="${row.ticker}">
        <span class="ins-target-logo" style="background:${row.color}">${row.badge}</span>
        <div>
          <div class="ins-target-ticker">${row.ticker}</div>
          <div class="ins-target-price-sub">Alvo ${row.targetPrice ? fmtAssetPrice(row.targetPrice, row.type) : "não definido"} · Atual ${fmtAssetPrice(row.currentPrice, row.type)}</div>
        </div>
      </div>
      <div class="ins-target-actions">
        <button type="button" class="ins-edit-target-btn" data-edit-target="${row.ticker}" title="Editar preço alvo">✎</button>
        <span class="ins-signal-pill ${row.signalClass}">${row.signal}</span>
      </div>
    </div>`;
}

function bindTargetRowEvents(container) {
  container.querySelectorAll("[data-target-ticker]").forEach((el) => {
    el.addEventListener("click", () => {
      const t = el.getAttribute("data-target-ticker");
      if (typeof openAssetDetailView === "function") {
        openAssetDetailView(t, "insights");
      }
    });
  });

  container.querySelectorAll("[data-edit-target]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const ticker = btn.getAttribute("data-edit-target");
      const tickerType = getAssetInfo(ticker).type;
      const currencyLabel = isUsdType(tickerType) ? "US$" : "R$";
      const currentTarget = state.customTargetPrices[ticker] || 0;
      const input = window.prompt(
        `Definir novo preço alvo (${currencyLabel}) para ${ticker}:`,
        currentTarget ? currentTarget.toFixed(2).replace(".", ",") : ""
      );
      if (input !== null) {
        // Aceita "1.234,56", "1234,56" e "1234.56" (antes "1.234,56" virava 1,23)
        const parsed = parsePtNumber(input);
        if (parsed > 0) {
          state.customTargetPrices[ticker] = Number(parsed.toFixed(2));
          saveInsightsPreferences();
          renderInsightsHub();
          renderAllTargetsView();
          evaluateInsightsPushTriggers();
          showToast(`Preço alvo de ${ticker} atualizado para ${fmtAssetPrice(parsed, tickerType)}`);
        } else {
          showToast("Valor inválido para o preço alvo.");
        }
      }
    });
  });
}

function renderAllTargetsView() {
  const container = document.getElementById("insights-all-targets-list");
  if (!container) return;
  let rows = getTargetRowsData();
  if (state.targetFilter !== "TODOS") {
    rows = rows.filter((r) => r.signal === state.targetFilter);
  }
  container.innerHTML = rows.length
    ? rows.map((r) => renderTargetRowHTML(r)).join("")
    : `<p class="muted-sub" style="padding:12px 0;">Nenhum ativo encontrado neste filtro.</p>`;
  bindTargetRowEvents(container);
}

function openIndexDetailView(indexKey) {
  // Índices que estão no painel novo abrem a página completa (histórico de 1 mês ao máximo)
  if (MKT_INDICATORS[indexKey]) {
    state.mktReturnView = "insights";
    openMarketIndicatorView(indexKey);
    return;
  }
  state.selectedIndexKey = indexKey || "IBOV";
  state.indexDetailPeriod = "1D";
  document.querySelectorAll("[data-idx-period]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-idx-period") === "1D");
  });
  renderIndexDetailView();
  switchActiveView("insights-index-detail");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderIndexDetailView() {
  const idx = MARKET_INDICES_CATALOG[state.selectedIndexKey] || MARKET_INDICES_CATALOG.IBOV;
  const period = state.indexDetailPeriod;
  const series = idx.series[period] || idx.series["1D"];
  const periodPct =
    period === "1D"
      ? idx.changePct
      : series.length > 1 && series[0] > 0
      ? ((series[series.length - 1] - series[0]) / series[0]) * 100
      : idx.changePct;
  const isPos = periodPct >= 0;

  document.getElementById("idx-detail-code").textContent = idx.code;
  document.getElementById("idx-detail-subtitle").textContent = `${idx.name} · ${idx.countryLabel}`;
  document.getElementById("idx-detail-points").textContent = fmtIndexNumber(idx.points);

  const chgEl = document.getElementById("idx-detail-change");
  chgEl.textContent = `${isPos ? "▲" : "▼"} ${Math.abs(periodPct).toFixed(2).replace(".", ",")}%`;
  chgEl.className = `idx-detail-change ${isPos ? "pos" : "neg"}`;

  document.getElementById("idx-detail-svg-wrap").innerHTML = buildSparklineSvg(series, isPos, 150, true);

  document.getElementById("idx-stat-open").textContent = fmtIndexNumber(idx.open);
  document.getElementById("idx-stat-prev").textContent = fmtIndexNumber(idx.prevClose);
  document.getElementById("idx-stat-high").textContent = fmtIndexNumber(idx.high);
  document.getElementById("idx-stat-low").textContent = fmtIndexNumber(idx.low);

  document.getElementById("idx-notify-sub").textContent = `Notificar quando o ${idx.code} oscilar`;
  const toggleSingle = document.getElementById("toggle-idx-single-notify");
  if (toggleSingle) {
    toggleSingle.checked = state.insightsPrefs.indexAlerts[idx.key] !== false;
  }
}

/* =====================================================================
   PAINEL MERCADO (Insights → Mercado): indicadores do Brasil e dos EUA,
   página de cada indicador com histórico de 1 mês até o máximo e rankings do pregão.
   Fontes: Banco Central (SGS), Yahoo (servidor de dados), Tesouro Transparente e brapi.
   ===================================================================== */
const MKT_PERIODS = ["1M", "6M", "1A", "3A", "5A", "10A", "MAX"];
const MKT_PERIOD_DAYS = { "1M": 31, "6M": 183, "1A": 366, "3A": 1096, "5A": 1827, "10A": 3653, MAX: null };
const MKT_PERIOD_TEXT = { "1M": "em 1 mês", "6M": "em 6 meses", "1A": "em 1 ano", "3A": "em 3 anos", "5A": "em 5 anos", "10A": "em 10 anos", MAX: "no histórico" };
const MKT_YAHOO_QUERY = {
  "1M": "range=1mo&interval=1d",
  "6M": "range=6mo&interval=1d",
  "1A": "range=1y&interval=1d",
  "3A": "range=5y&interval=1wk",
  "5A": "range=5y&interval=1wk",
  "10A": "range=10y&interval=1wk",
  MAX: "range=max&interval=1mo"
};

// unit: pts (pontos), pct (% a.a. ou 12m), pp (pontos percentuais), brl4 (R$ 0,0000), usd (US$)
// chg: como mostrar a variação do dia — "pct" (%) ou "pp" (pontos percentuais)
const MKT_INDICATORS = {
  IBOV: { label: "Ibovespa", region: "BR", unit: "pts", chg: "pct", src: "yahoo", symbol: "^BVSP", idxKey: "IBOV", fonte: "B3",
    about: "Principal índice da bolsa brasileira: a média do desempenho das ações mais negociadas da B3." },
  IFIX: { label: "IFIX", region: "BR", unit: "pts", chg: "pct", src: "yahoo", symbol: "XFIX11.SA", scaleToIdx: "IFIX", idxKey: "IFIX", fonte: "B3",
    histNote: "Histórico pelo ETF XFIX11, que replica o IFIX (o índice em si não tem série pública gratuita).",
    about: "Índice dos fundos imobiliários (FIIs) mais negociados da B3." },
  SELIC: { label: "Selic", region: "BR", unit: "pct", chg: "pp", src: "bcb", sgs: 432, freq: "d", tag: "a.a.", fonte: "Banco Central",
    about: "Taxa básica de juros, definida pelo Copom a cada 45 dias. Serve de referência para todos os juros do país." },
  CDI: { label: "CDI", region: "BR", unit: "pct", chg: "pp", src: "bcb", sgs: 4389, freq: "d", tag: "a.a.", fonte: "B3",
    about: "Taxa dos empréstimos de um dia entre bancos. É a referência da renda fixa pós-fixada (CDB, LCI, LCA)." },
  DIFUT: { label: "DI futuro", region: "BR", unit: "pct", chg: "pp", src: "td", serie: "prefixado", fonte: "Tesouro Direto (taxa prefixada)",
    histNote: "Referência pela taxa do Tesouro Prefixado de mesmo vencimento, que acompanha de perto o DI futuro da B3.",
    about: "Mostra quanto o mercado espera de juros até uma data futura. Sobe quando o mercado aposta em juros mais altos." },
  JUROREAL: { label: "Juro real", region: "BR", unit: "pct", chg: "pp", src: "td", serie: "juro-real", tag: "5 anos", fonte: "Tesouro Direto (IPCA+)",
    histNote: "Taxa do Tesouro IPCA+ com vencimento mais próximo de 5 anos.",
    about: "Quanto um título paga acima da inflação. É o ganho real de quem compra Tesouro IPCA+." },
  IPCA: { label: "IPCA", region: "BR", unit: "pct", chg: "pp", src: "bcb", sgs: 13522, freq: "m", tag: "12m", fonte: "IBGE",
    about: "Inflação oficial do Brasil, acumulada nos últimos 12 meses. A meta do Banco Central é 3%." },
  IGPM: { label: "IGP-M", region: "BR", unit: "pct", chg: "pp", src: "bcb", sgs: 189, freq: "m", acc12: true, tag: "12m", fonte: "FGV",
    about: "Índice de preços da FGV, acumulado em 12 meses. Usado para reajustar aluguéis e alguns contratos." },
  DOLAR: { label: "Dólar", region: "BR", unit: "brl4", chg: "pct", src: "bcb", sgs: 1, freq: "d", tag: "PTAX", fonte: "Banco Central",
    about: "Cotação oficial (PTAX) do dólar comercial, calculada pelo Banco Central a partir dos negócios do dia." },
  OURO: { label: "Ouro", region: "BR", unit: "usd", chg: "pct", src: "yahoo", symbol: "GC=F", tag: "onça", fonte: "Mercado internacional (COMEX)",
    about: "Preço da onça-troy (31,1 g) de ouro em dólar no mercado futuro de Nova York." },
  SPREAD: { label: "Spread", region: "BR", unit: "pp", chg: "pp", src: "bcb", sgs: 20783, freq: "m", fonte: "Banco Central",
    about: "Diferença média entre os juros que os bancos cobram nos empréstimos e o que pagam para captar." },
  SP500: { label: "S&P 500", region: "US", unit: "pts", chg: "pct", src: "yahoo", symbol: "^GSPC", idxKey: "SP500", fonte: "S&P Dow Jones Indices",
    about: "As 500 maiores empresas listadas nos EUA. É o principal termômetro da bolsa americana." },
  NDX: { label: "Nasdaq 100", region: "US", unit: "pts", chg: "pct", src: "yahoo", symbol: "^NDX", idxKey: "NDX", fonte: "Nasdaq",
    about: "As 100 maiores empresas não financeiras da Nasdaq, com muito peso de tecnologia." },
  DJI: { label: "Dow Jones", region: "US", unit: "pts", chg: "pct", src: "yahoo", symbol: "^DJI", idxKey: "DJI", fonte: "S&P Dow Jones Indices",
    about: "Índice tradicional com 30 grandes empresas americanas." },
  RUT: { label: "Russell 2000", region: "US", unit: "pts", chg: "pct", src: "yahoo", symbol: "^RUT", idxKey: "RUT", fonte: "FTSE Russell",
    about: "As 2.000 empresas menores (small caps) da bolsa americana." }
};
const MKT_ORDER = {
  BR: ["IBOV", "IFIX", "SELIC", "CDI", "DIFUT", "JUROREAL", "IPCA", "IGPM", "DOLAR", "OURO", "SPREAD"],
  US: ["SP500", "NDX", "DJI", "RUT"]
};

const MKT_PANEL_CACHE_KEY = "investe_mkt_panel_v1";
const MKT_MOVERS_CACHE_KEY = "investe_mkt_movers_v1";
const MKT_PANEL_TTL_MS = 15 * 60 * 1000;
const mktPanel = { data: {}, at: 0, loading: null, movers: null, moversAt: 0, moversLoading: null, hist: {}, prefixVenc: null };

(function hydrateMktPanel() {
  try {
    const saved = JSON.parse(localStorage.getItem(MKT_PANEL_CACHE_KEY) || "null");
    if (saved?.data) {
      mktPanel.data = saved.data;
      mktPanel.at = saved.at || 0;
      mktPanel.prefixVenc = saved.prefixVenc || null;
    }
    const mv = JSON.parse(localStorage.getItem(MKT_MOVERS_CACHE_KEY) || "null");
    if (mv?.rows) {
      mktPanel.movers = mv.rows;
      mktPanel.moversAt = mv.at || 0;
    }
  } catch (e) {}
})();

const mktNum = (v, d) => Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });

function fmtMktValue(unit, v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (unit === "pts") return mktNum(v, 0);
  if (unit === "pct") return `${mktNum(v, 2)}%`;
  if (unit === "pp") return `${mktNum(v, 2)} p.p.`;
  if (unit === "brl4") return `R$ ${mktNum(v, 4)}`;
  if (unit === "usd") return `US$ ${mktNum(v, v >= 1000 ? 0 : 2)}`;
  return mktNum(v, 2);
}

function fmtMktChange(chgUnit, v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  return chgUnit === "pp" ? `${sign}${mktNum(Math.abs(v), 2)} p.p.` : `${sign}${mktNum(Math.abs(v), 2)}%`;
}

function mktFmtMoney(v) {
  if (!(v > 0)) return "—";
  if (v >= 1e9) return `R$ ${mktNum(v / 1e9, 1)} bi`;
  if (v >= 1e6) return `R$ ${mktNum(v / 1e6, 1)} mi`;
  return `R$ ${mktNum(v / 1e3, 0)} mil`;
}

const mktDateBR = (d) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
const mktMonthBR = (d) => {
  const m = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][d.getUTCMonth()];
  return `${m}/${String(d.getUTCFullYear()).slice(2)}`;
};
// Data/hora de referência: hora se for de hoje, senão o dia
function mktRefLabel(ms, monthly = false) {
  if (!ms) return "";
  const d = new Date(ms);
  if (monthly) return mktMonthBR(d);
  // Banco Central e Tesouro dão só o dia (guardado às 12:00 UTC): mostra a data, não uma hora inventada
  if (d.getUTCHours() === 12 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) return mktDateBR(d);
  const today = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  if (d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) === today && d.getUTCHours() + d.getUTCMinutes() > 0) {
    return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  }
  return mktDateBR(d);
}

const bcbDateToMs = (s) => {
  const [d, m, y] = String(s || "").split("/").map(Number);
  return y ? Date.UTC(y, m - 1, d, 12) : null;
};
const msToBcbDate = (ms) => {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
};

// Série do Banco Central entre duas datas. A API limita séries diárias a 10 anos por consulta: divide em janelas.
async function fetchBcbRange(sgs, fromMs, toMs = Date.now()) {
  const windows = [];
  const tenYears = 9.9 * 365.25 * 86400000;
  for (let start = fromMs; start <= toMs; start += tenYears + 86400000) windows.push([start, Math.min(toMs, start + tenYears)]);
  // Janelas antes do início da série respondem com erro: ignora e fica com as que vieram
  const settled = await Promise.allSettled(
    windows.map(async ([a, b]) => {
      const url = `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${sgs}/dados?formato=json&dataInicial=${msToBcbDate(a)}&dataFinal=${msToBcbDate(b)}`;
      const res = await fetchWithTimeout(url, {}, 15000);
      if (!res.ok) throw new Error(`BCB ${sgs} HTTP ${res.status}`);
      const arr = await res.json();
      return Array.isArray(arr) ? arr : [];
    })
  );
  const parts = settled.filter((s) => s.status === "fulfilled").map((s) => s.value);
  if (!parts.length) throw new Error(`BCB ${sgs} indisponível`);
  const now = Date.now();
  const map = new Map();
  for (const row of parts.flat()) {
    const t = bcbDateToMs(row.data);
    const v = parseFloat(row.valor);
    if (t && t <= now && Number.isFinite(v)) map.set(t, v); // a Selic vem com datas futuras (meta até a próxima reunião)
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

// Variação mensal (IGP-M) -> acumulado em 12 meses
function accumulate12m(points) {
  const out = [];
  for (let i = 11; i < points.length; i++) {
    let acc = 1;
    for (let k = i - 11; k <= i; k++) acc *= 1 + points[k][1] / 100;
    out.push([points[i][0], Number(((acc - 1) * 100).toFixed(2))]);
  }
  return out;
}

function downsamplePoints(points, max = 420) {
  if (points.length <= max) return points;
  const step = points.length / max;
  const out = [];
  for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)]);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

function yahooPoints(result) {
  const ts = result?.timestamp || [];
  const closes = result?.indicators?.quote?.[0]?.close || [];
  const pts = [];
  ts.forEach((t, i) => {
    const c = closes[i];
    if (typeof c === "number" && c > 0) pts.push([t * 1000, c]);
  });
  return pts;
}

// Vencimento usado como "DI futuro": o Tesouro Prefixado (sem cupom) que vence daqui a ~1 ano
async function mktPrefixVenc() {
  if (!Object.keys(tesouroState.byTicker || {}).length) await fetchTesouroPrices().catch(() => {});
  const minTs = Date.now() + 300 * 86400000;
  const options = Object.values(tesouroState.byTicker || {})
    .filter((r) => /prefixado/i.test(r.tipo) && !/juros/i.test(r.tipo) && Date.parse(r.vencimento) >= minTs)
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  if (options[0]) mktPanel.prefixVenc = options[0].vencimento;
  return mktPanel.prefixVenc;
}

// Taxa atual pelos títulos de hoje (reserva quando o servidor ainda não tem /tesouro-serie)
function mktTesouroNow(meta) {
  const titles = Object.values(tesouroState.byTicker || {});
  if (meta.serie === "prefixado") {
    const t = titles.find((r) => /prefixado/i.test(r.tipo) && !/juros/i.test(r.tipo) && r.vencimento === mktPanel.prefixVenc);
    return t ? t.taxaVenda || t.taxaCompra : null;
  }
  const alvo = Date.now() + 5 * 365.25 * 86400000;
  let best = null;
  for (const r of titles) {
    if (!/^tesouro ipca\+$/i.test(String(r.tipo).trim())) continue;
    const diff = Math.abs(Date.parse(r.vencimento) - alvo);
    if (!best || diff < best.diff) best = { diff, r };
  }
  return best ? best.r.taxaVenda || best.r.taxaCompra : null;
}

async function fetchTesouroSerie(meta, periodo) {
  const params = { serie: meta.serie, periodo };
  if (meta.serie === "prefixado") {
    const venc = mktPanel.prefixVenc || (await mktPrefixVenc());
    if (!venc) return null;
    params.venc = venc;
  }
  const j = await proxyFetch("/tesouro-serie", params, 30000);
  if (!Array.isArray(j?.pontos) || !j.pontos.length) return null;
  return j.pontos.map(([d, v]) => [Date.parse(`${d}T12:00:00Z`), v]);
}

// Valor atual + variação de um indicador
async function loadMktIndicatorNow(key) {
  const meta = MKT_INDICATORS[key];
  if (meta.idxKey && meta.src === "yahoo") {
    const idx = MARKET_INDICES_CATALOG[meta.idxKey];
    if (!idx?.isLive) return null;
    return { value: idx.points, change: idx.changePct, ref: idx.marketTime ? idx.marketTime * 1000 : lastQuotesRefreshAt || Date.now() };
  }
  if (meta.src === "yahoo") {
    const r = await fetchYahooChart(meta.symbol, "interval=1d&range=5d");
    const price = r?.meta?.regularMarketPrice;
    if (!(price > 0)) return null;
    const pts = yahooPoints(r);
    const prev = r.meta.previousClose || (pts.length >= 2 ? pts[pts.length - 2][1] : null);
    return { value: price, change: prev > 0 ? ((price - prev) / prev) * 100 : null, ref: (r.meta.regularMarketTime || 0) * 1000 };
  }
  if (meta.src === "bcb") {
    const back = meta.freq === "m" ? (meta.acc12 ? 800 : 120) : 20;
    let pts = await fetchBcbRange(meta.sgs, Date.now() - back * 86400000);
    if (meta.acc12) pts = accumulate12m(pts);
    if (!pts.length) return null;
    const [t, v] = pts[pts.length - 1];
    const prev = pts.length >= 2 ? pts[pts.length - 2][1] : null;
    const change = prev === null ? null : meta.chg === "pct" ? ((v - prev) / prev) * 100 : v - prev;
    return { value: v, change, ref: t };
  }
  if (meta.src === "td") {
    const pts = hasDataProxy() ? await fetchTesouroSerie(meta, "1M").catch(() => null) : null;
    if (pts?.length) {
      mktPanel.hist[`${key}|1M`] = { at: Date.now(), points: pts };
      const [t, v] = pts[pts.length - 1];
      const prev = pts.length >= 2 ? pts[pts.length - 2][1] : null;
      return { value: v, change: prev === null ? null : v - prev, ref: t };
    }
    if (meta.serie === "prefixado") await mktPrefixVenc();
    const v = mktTesouroNow(meta);
    return v ? { value: v, change: null, ref: tesouroState.dataBase ? Date.parse(`${tesouroState.dataBase}T12:00:00Z`) : null } : null;
  }
  return null;
}

function refreshMarketPanelData(force = false) {
  if (!force && Date.now() - mktPanel.at < MKT_PANEL_TTL_MS && Object.keys(mktPanel.data).length) return Promise.resolve();
  if (mktPanel.loading) return mktPanel.loading;
  mktPanel.loading = (async () => {
    // Índices (Ibovespa, S&P...) vêm da atualização geral de cotações
    if (!Object.values(MARKET_INDICES_CATALOG).some((i) => i.isLive)) await fetchMarketIndicesData().catch(() => {});
    if (MKT_INDICATORS.DIFUT && !mktPanel.prefixVenc) await mktPrefixVenc().catch(() => {});
    const keys = Object.keys(MKT_INDICATORS);
    const results = await Promise.allSettled(keys.map((k) => loadMktIndicatorNow(k)));
    let changed = false;
    results.forEach((r, i) => {
      if (r.status === "fulfilled" && r.value && Number.isFinite(r.value.value)) {
        mktPanel.data[keys[i]] = r.value;
        changed = true;
      }
    });
    if (changed) {
      mktPanel.at = Date.now();
      safeLocalSet(MKT_PANEL_CACHE_KEY, JSON.stringify({ at: mktPanel.at, data: mktPanel.data, prefixVenc: mktPanel.prefixVenc }));
    }
  })().finally(() => {
    mktPanel.loading = null;
    if (document.getElementById("view-insights-market")?.classList.contains("active")) renderMarketPanelView();
  });
  return mktPanel.loading;
}

// Histórico de um indicador no período (cache de 1 hora na memória)
async function loadMktHistory(key, period) {
  const cacheKey = `${key}|${period}`;
  const cached = mktPanel.hist[cacheKey];
  if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.points;
  const meta = MKT_INDICATORS[key];
  const days = MKT_PERIOD_DAYS[period];
  const since = days ? Date.now() - days * 86400000 : null;
  let pts = [];

  if (meta.src === "yahoo") {
    const r = await fetchYahooChart(meta.symbol, MKT_YAHOO_QUERY[period], 12000);
    pts = yahooPoints(r);
    if (meta.scaleToIdx && pts.length) {
      // XFIX11 -> pontos do IFIX: mesma forma do gráfico, na escala do índice de hoje
      const idxNow = MARKET_INDICES_CATALOG[meta.scaleToIdx]?.points || mktPanel.data[key]?.value;
      const last = pts[pts.length - 1][1];
      if (idxNow > 0 && last > 0) pts = pts.map(([t, v]) => [t, (v * idxNow) / last]);
    }
  } else if (meta.src === "bcb") {
    const from = since ? since - (meta.acc12 ? 370 * 86400000 : 0) : Date.UTC(1995, 0, 1);
    pts = await fetchBcbRange(meta.sgs, from);
    if (meta.acc12) pts = accumulate12m(pts);
    pts = downsamplePoints(pts);
  } else if (meta.src === "td") {
    pts = (hasDataProxy() ? await fetchTesouroSerie(meta, period).catch(() => null) : null) || [];
  }

  if (since) pts = pts.filter(([t]) => t >= since);
  if (pts.length) mktPanel.hist[cacheKey] = { at: Date.now(), points: pts };
  return pts;
}

/* ---------- Painel ---------- */
// Índices de bolsa: sempre a cotação mais recente da atualização geral (a cada 15 min)
function mktCurrent(key) {
  const meta = MKT_INDICATORS[key];
  const idx = meta?.idxKey ? MARKET_INDICES_CATALOG[meta.idxKey] : null;
  if (idx?.isLive && meta.src === "yahoo") {
    return { value: idx.points, change: idx.changePct, ref: idx.marketTime ? idx.marketTime * 1000 : lastQuotesRefreshAt || Date.now() };
  }
  return mktPanel.data[key] || null;
}

function mktTileHTML(key) {
  const meta = MKT_INDICATORS[key];
  const d = mktCurrent(key);
  const ch = d?.change;
  const dir = !Number.isFinite(ch) || Math.abs(ch) < 0.005 ? "flat" : ch > 0 ? "up" : "down";
  const badge =
    dir === "flat"
      ? ""
      : `<span class="mkt-badge ${dir}">${dir === "up" ? "▲" : "▼"} ${fmtMktChange(meta.chg, ch)}</span>`;
  let ref = "";
  if (key === "DIFUT" && mktPanel.prefixVenc) ref = mktMonthBR(new Date(`${mktPanel.prefixVenc}T12:00:00Z`));
  const when = d?.ref ? mktRefLabel(d.ref, MKT_INDICATORS[key].freq === "m") : "";
  const metaText = [meta.tag || (meta.idxKey && Number.isFinite(ch) && dir === "flat" ? fmtMktChange("pct", ch) : ""), ref, when]
    .filter(Boolean)
    .join(" · ");
  return `
    <button type="button" class="mkt-tile ${dir}" data-mkt-open="${key}">
      <span class="mkt-tile-label">${escapeHtml(meta.label)}</span>
      <span class="mkt-tile-value">${d ? fmtMktValue(meta.unit, d.value) : "—"}</span>
      <span class="mkt-tile-meta">${badge}<span class="mkt-tile-when">${escapeHtml(metaText || (d ? "" : "carregando…"))}</span></span>
    </button>`;
}

const MKT_CARD_ICON = {
  BR: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>',
  US: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>',
  RANK: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>'
};

function mktCardHead(icon, title, sub) {
  return `
    <div class="mkt-card-head">
      <span class="mkt-square-icon">${icon}</span>
      <div>
        <div class="ins-card-title">${title}</div>
        <div class="ins-card-sub">${sub}</div>
      </div>
    </div>`;
}

function renderMarketPanelView() {
  const box = document.getElementById("mkt-panel-content");
  const bannerTitle = document.getElementById("market-closing-banner-title");
  if (!box) return;
  const region = state.marketRegion === "US" ? "US" : "BR";
  if (bannerTitle) bannerTitle.textContent = region === "BR" ? "Fechamento do pregão" : "Fechamento de Nova York";

  const updated = mktPanel.at
    ? `Atualizado ${mktRefLabel(mktPanel.at).includes(":") ? "às " : "em "}${mktRefLabel(mktPanel.at)}`
    : "Buscando os dados…";
  const tiles = MKT_ORDER[region].map(mktTileHTML).join("");
  let html =
    region === "BR"
      ? `<div class="ins-card mkt-gold-card">${mktCardHead(MKT_CARD_ICON.BR, "Mercado e índices", `Bolsa, juros, inflação e moedas · ${updated}`)}<div class="mkt-tiles-grid">${tiles}</div></div>`
      : `<div class="ins-card mkt-gold-card">${mktCardHead(MKT_CARD_ICON.US, "Mercado EUA", `Principais índices de Nova York · ${updated}`)}<div class="mkt-tiles-grid">${tiles}</div></div>`;
  if (region === "BR") html += renderMktMoversHTML();
  box.innerHTML = html;

  refreshMarketPanelData();
  if (region === "BR") ensureMktMovers();
}

/* ---------- Rankings do pregão (brapi: lista completa da B3 numa consulta) ---------- */
function ensureMktMovers(force = false) {
  if (!force && mktPanel.movers && Date.now() - mktPanel.moversAt < 30 * 60 * 1000) return Promise.resolve();
  if (mktPanel.moversLoading) return mktPanel.moversLoading;
  mktPanel.moversLoading = (async () => {
    const data = await brapiFetch("/quote/list", { type: "stock", limit: "2000" }, 20000);
    const rows = (data?.stocks || [])
      .filter((r) => r && /^[A-Z0-9]{4,7}$/.test(r.stock || "") && !/F$/.test(r.stock) && r.close > 0)
      .map((r) => ({
        t: r.stock,
        n: prettifyB3Name(r.name || r.stock),
        c: Number(r.change) || 0,
        v: (Number(r.volume) || 0) * r.close,
        m: Number(r.market_cap) || 0
      }));
    if (!rows.length) return;
    mktPanel.movers = rows;
    mktPanel.moversAt = Date.now();
    safeLocalSet(MKT_MOVERS_CACHE_KEY, JSON.stringify({ at: mktPanel.moversAt, rows }));
  })()
    .catch(() => {})
    .finally(() => {
      mktPanel.moversLoading = null;
      if (document.getElementById("view-insights-market")?.classList.contains("active") && state.marketRegion !== "US") {
        const holder = document.getElementById("mkt-movers");
        if (holder) holder.outerHTML = renderMktMoversHTML();
      }
    });
  return mktPanel.moversLoading;
}

function mktMoverRow(r, valueHTML) {
  const initials = r.t.slice(0, 2);
  return `
    <button type="button" class="mkt-mover-row" data-mkt-ticker="${escapeHtml(r.t)}">
      <span class="mkt-mover-avatar">${escapeHtml(initials)}</span>
      <span class="mkt-mover-text">
        <span class="mkt-mover-ticker">${escapeHtml(r.t)}</span>
        <span class="mkt-mover-name">${escapeHtml(r.n)}</span>
      </span>
      <span class="mkt-mover-value">${valueHTML}</span>
    </button>`;
}

function renderMktMoversHTML() {
  const rows = mktPanel.movers;
  const when = mktPanel.moversAt ? `atualizado ${mktRefLabel(mktPanel.moversAt).includes(":") ? "às " : "em "}${mktRefLabel(mktPanel.moversAt)}` : "";
  if (!rows?.length) {
    return `<div id="mkt-movers" class="ins-card mkt-gold-card">${mktCardHead(MKT_CARD_ICON.RANK, "Rankings do pregão", "Carregando as ações da B3…")}</div>`;
  }
  const liquid = rows.filter((r) => r.v >= 5e6);
  const pill = (c) => `<span class="mkt-badge ${c >= 0 ? "up" : "down"}">${c >= 0 ? "▲" : "▼"} ${fmtMktChange("pct", c)}</span>`;
  // Maiores empresas: uma linha por empresa (PETR3 e PETR4 contam uma vez, fica a classe mais negociada)
  const byCompany = new Map();
  [...rows].sort((a, b) => b.v - a.v).forEach((r) => {
    if (!byCompany.has(r.n)) byCompany.set(r.n, r);
  });
  const cards = [
    { title: "Maiores altas", sub: "Ações com mais de R$ 5 mi negociados no dia", list: [...liquid].sort((a, b) => b.c - a.c).slice(0, 5), val: (r) => pill(r.c) },
    { title: "Maiores quedas", sub: "Ações com mais de R$ 5 mi negociados no dia", list: [...liquid].sort((a, b) => a.c - b.c).slice(0, 5), val: (r) => pill(r.c) },
    { title: "Mais negociadas", sub: "Volume financeiro no dia", list: [...rows].sort((a, b) => b.v - a.v).slice(0, 5), val: (r) => `<span class="mkt-mover-amount">${mktFmtMoney(r.v)}</span>` },
    { title: "Maiores empresas", sub: "Valor de mercado", list: [...byCompany.values()].sort((a, b) => b.m - a.m).slice(0, 5), val: (r) => `<span class="mkt-mover-amount">${mktFmtMoney(r.m)}</span>` }
  ];
  return `
    <div id="mkt-movers">
      <div class="mkt-section-title">
        <h2 class="section-subtitle">Rankings do pregão</h2>
        <span class="ins-card-sub">Ações da B3 · ${when}</span>
      </div>
      <div class="mkt-movers-grid">
        ${cards
          .map(
            (c) => `
          <div class="ins-card mkt-gold-card mkt-mover-card">
            <div class="ins-row-between mkt-mover-head">
              <div>
                <div class="ins-card-title">${c.title}</div>
                <div class="ins-card-sub">${c.sub}</div>
              </div>
              <button type="button" class="mkt-link-btn" data-mkt-rankings>Rankings →</button>
            </div>
            ${c.list.map((r) => mktMoverRow(r, c.val(r))).join("") || '<p class="ins-card-sub">Sem dados agora.</p>'}
          </div>`
          )
          .join("")}
      </div>
    </div>`;
}

/* ---------- Detalhe do indicador ---------- */
function openMarketIndicatorView(key) {
  if (!MKT_INDICATORS[key]) return;
  state.mktIndicatorKey = key;
  state.mktIndicatorPeriod = state.mktIndicatorPeriod || "1A";
  renderMarketIndicatorView();
  switchActiveView("insights-indicator");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function mktCssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

async function renderMarketIndicatorView() {
  const key = state.mktIndicatorKey;
  const meta = MKT_INDICATORS[key];
  if (!meta) return;
  const period = state.mktIndicatorPeriod || "1A";
  const d = mktCurrent(key);
  const setText = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };

  const vencLabel = key === "DIFUT" && mktPanel.prefixVenc ? ` (${mktMonthBR(new Date(`${mktPanel.prefixVenc}T12:00:00Z`))})` : "";
  setText("mkt-detail-title", `${meta.label}${meta.tag && ["5 anos", "12m"].includes(meta.tag) ? ` ${meta.tag}` : ""}${vencLabel}`);
  setText("mkt-detail-source", `Fonte: ${meta.fonte}`);
  setText("mkt-detail-value", d ? fmtMktValue(meta.unit, d.value) : "—");
  const dayEl = document.getElementById("mkt-detail-day");
  if (dayEl) {
    const ch = d?.change;
    const freqText = meta.freq === "m" ? "no mês" : "no dia";
    dayEl.textContent = !Number.isFinite(ch)
      ? "Sem variação disponível"
      : Math.abs(ch) < 0.005
      ? `Estável ${freqText}`
      : `${fmtMktChange(meta.chg, ch)} ${freqText}`;
    dayEl.className = `mkt-detail-day ${!Number.isFinite(ch) || Math.abs(ch) < 0.005 ? "" : ch > 0 ? "var-up" : "var-down"}`;
  }
  if (d?.ref) {
    const ref = new Date(d.ref);
    const isMonthly = meta.freq === "m";
    const hasTime = !isMonthly && ref.getUTCHours() !== 12;
    setText(
      "mkt-detail-consulted",
      isMonthly
        ? `Dado de referência: ${mktMonthBR(ref)}.`
        : !hasTime
        ? `Dado de ${ref.toLocaleDateString("pt-BR", { timeZone: "UTC" })} (${meta.fonte.split(" (")[0]}).`
        : `Consultado em ${ref.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}${hasTime ? ` às ${ref.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}` : ""}.`
    );
  } else setText("mkt-detail-consulted", "");
  setText("mkt-detail-about-text", meta.about || "");

  document.querySelectorAll("[data-mkt-hist]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-mkt-hist") === period));

  // Resumo do pregão e alerta: só para os índices de bolsa
  const idx = meta.idxKey ? MARKET_INDICES_CATALOG[meta.idxKey] : null;
  document.getElementById("mkt-detail-session-card")?.classList.toggle("hidden", !idx?.isLive);
  document.getElementById("mkt-detail-notify-card")?.classList.toggle("hidden", !idx);
  if (idx) {
    setText("mkt-stat-open", fmtIndexNumber(idx.open));
    setText("mkt-stat-prev", fmtIndexNumber(idx.prevClose));
    setText("mkt-stat-high", fmtIndexNumber(idx.high));
    setText("mkt-stat-low", fmtIndexNumber(idx.low));
    setText("mkt-notify-sub", `Notificar quando o ${meta.label} oscilar`);
    const tg = document.getElementById("toggle-mkt-notify");
    if (tg) tg.checked = state.insightsPrefs.indexAlerts[meta.idxKey] !== false;
  }

  const empty = document.getElementById("mkt-chart-empty");
  const showEmpty = (msg) => {
    if (empty) {
      empty.textContent = msg;
      empty.classList.remove("hidden");
    }
  };
  setText("mkt-chart-label", `${meta.label}${d ? ` ${fmtMktValue(meta.unit, d.value)}${meta.unit === "pts" ? " pts" : ""}` : ""}`);
  setText("mkt-chart-change", "—");
  setText("mkt-chart-range", "");
  setText("mkt-chart-note", meta.histNote || "");
  showEmpty("Carregando histórico…");
  if (state.charts.mktDetail) {
    state.charts.mktDetail.destroy();
    state.charts.mktDetail = null;
  }

  const requested = `${key}|${period}`;
  let pts = [];
  try {
    pts = await loadMktHistory(key, period);
  } catch (e) {
    console.warn("Histórico indisponível:", key, period, e?.message || e);
  }
  if (`${state.mktIndicatorKey}|${state.mktIndicatorPeriod || "1A"}` !== requested) return; // trocou de tela/período
  if (pts.length < 2) {
    showEmpty(
      meta.src === "td" && hasDataProxy()
        ? "Histórico indisponível agora. Se o servidor de dados ainda não foi atualizado, publique a versão nova do worker."
        : "Histórico indisponível no momento."
    );
    return;
  }
  empty?.classList.add("hidden");

  const first = pts[0][1];
  const last = pts[pts.length - 1][1];
  const periodChange = meta.unit === "pct" || meta.unit === "pp" ? last - first : ((last - first) / first) * 100;
  const chgUnit = meta.unit === "pct" || meta.unit === "pp" ? "pp" : "pct";
  const up = periodChange >= 0;
  const chEl = document.getElementById("mkt-chart-change");
  if (chEl) {
    const realSpanDays = (pts[pts.length - 1][0] - pts[0][0]) / 86400000;
    const wanted = MKT_PERIOD_DAYS[period];
    const spanText =
      !wanted || realSpanDays < wanted * 0.8
        ? `desde ${new Date(pts[0][0]).toLocaleDateString("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" }).replace(" de ", "/").replace(".", "")}`
        : MKT_PERIOD_TEXT[period];
    chEl.textContent = `${fmtMktChange(chgUnit, periodChange)} ${spanText}`;
    chEl.className = `mkt-chart-change ${Math.abs(periodChange) < 0.005 ? "" : up ? "var-up" : "var-down"}`;
  }
  const values = pts.map((p) => p[1]);
  const gapDays = pts.length > 1 ? (pts[pts.length - 1][0] - pts[0][0]) / 86400000 / (pts.length - 1) : 1;
  const cadence =
    meta.freq === "m"
      ? "Valor de cada mês"
      : gapDays <= 4
      ? meta.src === "yahoo" ? "Fechamento de cada pregão" : "Valor de cada dia"
      : meta.src === "yahoo"
      ? gapDays <= 10 ? "Fechamento semanal" : "Fechamento mensal"
      : "Amostras ao longo do período";
  setText("mkt-chart-range", `${cadence} · máx. ${fmtMktValue(meta.unit, Math.max(...values))} · mín. ${fmtMktValue(meta.unit, Math.min(...values))} no período`);

  const canvas = document.getElementById("mkt-detail-chart");
  if (!canvas || typeof Chart === "undefined") return;
  // Troca rápida de período: garante que não sobra gráfico anterior no mesmo canvas
  Chart.getChart(canvas)?.destroy();
  state.charts.mktDetail = null;
  const color = up ? mktCssVar("--green", "#16a34a") : mktCssVar("--red", "#dc2626");
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, 220);
  grad.addColorStop(0, up ? "rgba(22, 163, 74, 0.18)" : "rgba(220, 38, 38, 0.16)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  const longRange = (pts[pts.length - 1][0] - pts[0][0]) / 86400000 > 400;
  state.charts.mktDetail = new Chart(ctx, {
    type: "line",
    data: {
      labels: pts.map((p) =>
        new Date(p[0]).toLocaleDateString("pt-BR", longRange || meta.freq === "m" ? { month: "short", year: "2-digit", timeZone: "UTC" } : { day: "2-digit", month: "2-digit", timeZone: "UTC" })
      ),
      datasets: [{ data: values, borderColor: color, backgroundColor: grad, fill: true, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 3, tension: 0.15 }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: (items) => new Date(pts[items[0].dataIndex][0]).toLocaleDateString("pt-BR", { timeZone: "UTC", ...(meta.freq === "m" ? { month: "long", year: "numeric" } : {}) }),
            label: (item) => fmtMktValue(meta.unit, item.raw)
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 5, maxRotation: 0, color: "#6b7280", font: { size: 10 } } },
        y: {
          position: "right",
          grid: { color: "rgba(229, 231, 235, 0.7)" },
          ticks: { maxTicksLimit: 5, color: "#6b7280", font: { size: 10 }, callback: (v) => (meta.unit === "pts" || meta.unit === "usd" ? mktNum(v, 0) : mktNum(v, meta.unit === "brl4" ? 2 : 1)) }
        }
      }
    }
  });
}

/* =====================================================================
   FERRAMENTAS DO INSIGHTS: carrossel, Quanto teria rendido/hoje, Renda fixa
   ===================================================================== */
const fmtToolPct = (v) => `${mktNum(Number(v) || 0, 2)}%`;
const TOOL_ICON = (paths) =>
  `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

const INSIGHTS_TOOLS = [
  {
    key: "rendido",
    title: "Quanto teria rendido?",
    text: "Veja quanto as suas ações, ou as que você escolher, teriam rendido desde 2011, contra o CDI e o Ibovespa.",
    chips: ["Suas ações", "Seus filtros", "Desde 2011"],
    cta: "Simular agora",
    icon: TOOL_ICON('<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline>'),
    open: () => openSimulatorTool("rendido")
  },
  {
    key: "hoje",
    title: "Quanto teria hoje",
    text: "Quanto valeria hoje um valor aplicado numa ação no passado, comparado com CDI, Ibovespa e inflação.",
    chips: ["Com dividendos", "Contra o CDI", "Contra a inflação"],
    cta: "Fazer a conta",
    icon: TOOL_ICON('<circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline>'),
    open: () => openSimulatorTool("hoje")
  },
  {
    key: "agenda",
    title: "Agenda da bolsa",
    text: "Datas com e pagamentos de proventos mês a mês, e os próximos balanços das suas empresas.",
    chips: ["Datas com", "Pagamentos", "Próximos balanços"],
    cta: "Ver a agenda",
    icon: TOOL_ICON('<rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>'),
    open: () => openDividendAgendaView("Ações", "insights")
  },
  {
    key: "radar",
    title: "Radar de dividendos",
    text: "Os meses em que cada empresa da sua carteira costuma pagar proventos, olhando os últimos 5 anos.",
    chips: ["Últimos 5 anos", "Mês a mês", "Sua carteira"],
    cta: "Abrir o radar",
    icon: TOOL_ICON('<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="12" x2="18.4" y2="5.6"></line>'),
    open: () => openRadarTool()
  },
  {
    key: "renda-fixa",
    title: "Renda fixa",
    text: "CDB, LCI, Tesouro prefixado, IPCA+ e poupança lado a lado, já sem imposto.",
    chips: ["IR", "IOF", "Poupança"],
    cta: "Comparar aplicações",
    icon: TOOL_ICON('<polygon points="12 2 2 7 22 7 12 2"></polygon><line x1="6" y1="7" x2="6" y2="18"></line><line x1="10" y1="7" x2="10" y2="18"></line><line x1="14" y1="7" x2="14" y2="18"></line><line x1="18" y1="7" x2="18" y2="18"></line><line x1="3" y1="21" x2="21" y2="21"></line>'),
    open: () => openRendaFixaTool()
  },
  {
    key: "rankings",
    title: "Rankings",
    text: "As melhores empresas por dividendos, lucro, rentabilidade e valor, com dados reais.",
    chips: ["Ações", "FIIs", "Tesouro"],
    cta: "Ver os rankings",
    icon: TOOL_ICON('<line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line>'),
    open: () => openRankingsHub("acoes", "insights")
  },
  {
    key: "diretores",
    title: "O que os diretores fizeram",
    text: "Compras e vendas de controladores e diretores das suas empresas nos últimos 12 meses, com dados oficiais da CVM.",
    chips: ["Últimos 12 meses", "Por empresa", "Dados da CVM"],
    cta: "Ver as negociações",
    icon: TOOL_ICON('<circle cx="9" cy="7" r="3.5"></circle><path d="M2.5 20a6.5 6.5 0 0 1 13 0"></path><polyline points="16 11 19 8 22 11"></polyline><line x1="19" y1="8" x2="19" y2="17"></line>'),
    open: () => openInsidersTool()
  },
  {
    key: "calculadoras",
    title: "Calculadoras",
    text: "Faça as contas do seu plano: juros compostos, tempo até a meta e renda com dividendos.",
    chips: ["Juros compostos", "Tempo até a meta", "Renda com dividendos"],
    cta: "Fazer as contas",
    icon: TOOL_ICON('<rect x="4" y="2" width="16" height="20" rx="2"></rect><line x1="8" y1="6" x2="16" y2="6"></line><line x1="8" y1="11" x2="8" y2="11.01"></line><line x1="12" y1="11" x2="12" y2="11.01"></line><line x1="16" y1="11" x2="16" y2="11.01"></line><line x1="8" y1="15" x2="8" y2="15.01"></line><line x1="12" y1="15" x2="12" y2="15.01"></line><line x1="16" y1="15" x2="16" y2="18"></line><line x1="8" y1="18" x2="12" y2="18"></line>'),
    open: () => {
      state.calcReturnView = "insights";
      switchActiveView("calculators");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  },
  {
    key: "comparar",
    title: "Comparar empresas",
    text: "Coloque até 4 empresas lado a lado: dividendos, P/L, ROE, margem, crescimento e desempenho da ação.",
    chips: ["Por carteira", "Por setor", "Pelo nome"],
    cta: "Começar uma comparação",
    icon: TOOL_ICON('<line x1="12" y1="3" x2="12" y2="21"></line><path d="M5 7h14"></path><path d="M5 7l-3 7a4 4 0 0 0 6 0z"></path><path d="M19 7l-3 7a4 4 0 0 0 6 0z"></path>'),
    open: () => openCompareTool()
  }
];

const toolsCarousel = { index: 0, paused: false, lastTouch: 0, timer: null };

function renderToolsCarousel() {
  const track = document.getElementById("tools-carousel-track");
  if (!track) return;
  if (!track.children.length) {
    track.innerHTML = INSIGHTS_TOOLS.map(
      (t, i) => `
      <article class="tool-slide" data-tool-index="${i}" aria-label="${i + 1} de ${INSIGHTS_TOOLS.length}">
        <div class="tool-slide-top">
          <span class="tool-slide-pill">Ferramenta</span>
          <span class="tool-slide-icon">${t.icon}</span>
        </div>
        <h3 class="tool-slide-title">${t.title}</h3>
        <p class="tool-slide-text">${t.text}</p>
        <div class="tool-slide-chips">${t.chips.map((c) => `<span>${c}</span>`).join("")}</div>
        <button type="button" class="tool-slide-cta" data-tool-open="${t.key}">${t.cta} →</button>
      </article>`
    ).join("");
  }
  updateToolsCarouselCount();
  if (!toolsCarousel.timer) {
    // Avança sozinho a cada 7 s (para quando a pessoa mexe, pausa ou sai da tela)
    toolsCarousel.timer = setInterval(() => {
      const active = document.getElementById("view-insights")?.classList.contains("active");
      if (!active || toolsCarousel.paused || document.hidden || Date.now() - toolsCarousel.lastTouch < 12000) return;
      goToToolSlide(toolsCarousel.index + 1);
    }, 7000);
  }
}

function updateToolsCarouselCount() {
  const el = document.getElementById("tools-carousel-count");
  if (el) el.textContent = `${toolsCarousel.index + 1}/${INSIGHTS_TOOLS.length}`;
}

function goToToolSlide(i) {
  const track = document.getElementById("tools-carousel-track");
  if (!track) return;
  const n = INSIGHTS_TOOLS.length;
  toolsCarousel.index = ((i % n) + n) % n;
  track.scrollTo({ left: track.clientWidth * toolsCarousel.index, behavior: "smooth" });
  updateToolsCarouselCount();
}

/* ---------- Dados mensais (cache de 6 h na memória) ---------- */
const toolDataCache = new Map();
async function toolCached(key, loader, ttlMs = 6 * 60 * 60 * 1000) {
  const hit = toolDataCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await loader();
  if (value) toolDataCache.set(key, { at: Date.now(), value });
  return value;
}

const monthKeyOf = (ms) => {
  const d = new Date(ms + 12 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthLabel = (key) => {
  const [y, m] = key.split("-").map(Number);
  return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][m - 1]}/${y}`;
};
function monthRange(fromKey, toKey) {
  const out = [];
  let [y, m] = fromKey.split("-").map(Number);
  const [ty, tm] = toKey.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}
const prevMonthKey = (key) => {
  let [y, m] = key.split("-").map(Number);
  m--;
  if (m < 1) {
    m = 12;
    y--;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
};

// Fechamento de cada mês: { "2020-01": {close, adj} }
function loadMonthlyYahoo(symbol) {
  return toolCached(`y:${symbol}`, async () => {
    const r = await fetchYahooChart(symbol, "range=max&interval=1mo", 15000);
    const ts = r?.timestamp || [];
    const closes = r?.indicators?.quote?.[0]?.close || [];
    const adj = r?.indicators?.adjclose?.[0]?.adjclose || [];
    const map = {};
    ts.forEach((t, i) => {
      const c = closes[i];
      if (typeof c === "number" && c > 0) map[monthKeyOf(t * 1000)] = { close: c, adj: typeof adj[i] === "number" && adj[i] > 0 ? adj[i] : c };
    });
    return Object.keys(map).length ? map : null;
  });
}

// Taxa de cada mês (% no mês) de uma série do Banco Central: { "2020-01": 0.38 }
function loadMonthlyBcb(sgs) {
  return toolCached(`b:${sgs}`, async () => {
    const pts = await fetchBcbRange(sgs, Date.UTC(1995, 0, 1));
    const map = {};
    pts.forEach(([t, v]) => (map[monthKeyOf(t)] = v));
    return Object.keys(map).length ? map : null;
  });
}

// Valor mês a mês, preenchendo meses sem negócio com o último conhecido
function seriesOnMonths(map, months, field) {
  let last = null;
  return months.map((k) => {
    const v = map?.[k];
    if (v !== undefined && v !== null) last = typeof v === "object" ? v[field] : v;
    return last;
  });
}

/* ---------- Quanto teria rendido / Quanto teria hoje ---------- */
const simState = { mode: "hoje", source: "carteira", tickers: [] };

function simEligibleType(type) {
  return type !== "Tesouro Direto";
}

function simPortfolioTickers() {
  try {
    return getConsolidatedPositions()
      .filter((p) => simEligibleType(p.type) && !isTesouroTicker(p.ticker))
      .map((p) => p.ticker)
      .slice(0, 12);
  } catch (e) {
    return [];
  }
}

function openSimulatorTool(mode, returnTo = "insights") {
  simState.mode = mode;
  state.toolReturnView = returnTo;
  const isRendido = mode === "rendido";
  document.getElementById("sim-title").textContent = isRendido ? "Quanto teria rendido?" : "Quanto teria hoje?";
  document.getElementById("sim-sub").textContent = isRendido
    ? "Um grupo de ações desde a data escolhida, contra o CDI e o Ibovespa"
    : "Um valor aplicado no passado, comparado com CDI, Ibovespa e inflação";
  document.getElementById("sim-source-seg").classList.toggle("hidden", !isRendido);
  document.getElementById("sim-ticker-label").textContent = isRendido ? "Ativos (até 12, divididos em partes iguais)" : "Ativo";

  const now = new Date();
  const startInput = document.getElementById("sim-start");
  startInput.max = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  startInput.min = "1995-01";
  startInput.value = isRendido ? "2011-01" : `${now.getFullYear() - 5}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  if (isRendido) {
    simState.source = "carteira";
    simState.tickers = simPortfolioTickers();
  } else {
    simState.tickers = simState.tickers.slice(0, 1);
    if (!simState.tickers.length) simState.tickers = simPortfolioTickers().slice(0, 1); // começa com uma ação da carteira
  }
  document.querySelectorAll("[data-sim-source]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-sim-source") === simState.source));
  renderSimChips();
  document.getElementById("sim-result").classList.add("hidden");
  switchActiveView("tool-simulator");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderSimChips() {
  const box = document.getElementById("sim-chips");
  if (!box) return;
  box.innerHTML = simState.tickers.length
    ? simState.tickers
        .map((t) => `<span class="sim-chip">${escapeHtml(t)}<button type="button" data-sim-remove="${escapeHtml(t)}" aria-label="Remover ${escapeHtml(t)}">×</button></span>`)
        .join("")
    : `<span class="ins-card-sub">${simState.mode === "rendido" && simState.source === "carteira" ? "Sua carteira não tem ações para simular. Escolha os ativos." : "Nenhum ativo escolhido."}</span>`;
}

function addSimTicker(ticker) {
  const t = String(ticker || "").toUpperCase();
  if (!t) return;
  if (simState.mode === "hoje") simState.tickers = [t];
  else if (!simState.tickers.includes(t)) {
    if (simState.tickers.length >= 12) {
      showToast("No máximo 12 ativos por simulação.");
      return;
    }
    simState.tickers.push(t);
  }
  renderSimChips();
}

function renderSimSuggestions(query) {
  const box = document.getElementById("sim-suggestions");
  if (!box) return;
  const q = String(query || "").trim();
  if (q.length < 2) {
    box.classList.add("hidden");
    return;
  }
  const matches = searchAssets(q, { limit: 8 }).filter((m) => simEligibleType(m.type) && !isTesouroTicker(m.ticker));
  if (!matches.length) {
    box.classList.add("hidden");
    return;
  }
  box.innerHTML = matches
    .map(
      (m) => `
      <div class="suggestion-item" data-sim-pick="${escapeHtml(m.ticker)}">
        <span>${escapeHtml(m.ticker)} • ${escapeHtml(m.name || "")}</span>
        <span class="muted-sub">${escapeHtml(m.type || "")}</span>
      </div>`
    )
    .join("");
  box.classList.remove("hidden");
}

function simYahooSymbol(ticker) {
  const type = getAssetInfo(ticker).type;
  if (type === "Criptomoedas") return { symbol: `${ticker}-USD`, usd: true };
  const sym = yahooSymbolFor(ticker, type);
  return sym ? { symbol: sym, usd: isUsdType(type) } : null;
}

async function runSimulation() {
  const tickers = simState.tickers.slice();
  if (!tickers.length) {
    showToast(simState.mode === "hoje" ? "Escolha um ativo para simular." : "Escolha pelo menos um ativo.");
    return;
  }
  const amount = parsePtNumber(document.getElementById("sim-amount").value);
  if (!(amount > 0)) {
    showToast("Informe o valor aplicado.");
    return;
  }
  const startKey = document.getElementById("sim-start").value;
  if (!/^\d{4}-\d{2}$/.test(startKey)) {
    showToast("Escolha o mês de início.");
    return;
  }
  const withDiv = document.getElementById("sim-dividends").checked;
  const btn = document.getElementById("btn-run-sim");
  btn.disabled = true;
  btn.textContent = "Buscando histórico…";

  try {
    const nowKey = monthKeyOf(Date.now());
    const baseKey = prevMonthKey(startKey); // aplica no começo do mês = fechamento do mês anterior
    const months = monthRange(baseKey, nowKey);

    const [cdi, ipca, ibov, fx] = await Promise.all([
      loadMonthlyBcb(4391).catch(() => null),
      loadMonthlyBcb(433).catch(() => null),
      loadMonthlyYahoo("^BVSP").catch(() => null),
      tickers.some((t) => simYahooSymbol(t)?.usd) ? loadMonthlyYahoo("BRL=X").catch(() => null) : Promise.resolve(null)
    ]);

    const assetResults = await Promise.all(
      tickers.map(async (t) => {
        const info = simYahooSymbol(t);
        if (!info) return { ticker: t, error: "sem histórico disponível" };
        const map = await loadMonthlyYahoo(info.symbol).catch(() => null);
        if (!map) return { ticker: t, error: "sem histórico disponível" };
        const firstKey = Object.keys(map).sort()[0];
        if (!map[baseKey] && firstKey > baseKey) return { ticker: t, error: `histórico só a partir de ${monthLabel(firstKey)}` };
        let prices = seriesOnMonths(map, months, withDiv ? "adj" : "close");
        if (info.usd) {
          if (!fx) return { ticker: t, error: "sem cotação do dólar" };
          const fxs = seriesOnMonths(fx, months, "close");
          prices = prices.map((p, i) => (p && fxs[i] ? p * fxs[i] : null));
        }
        if (!prices[0]) return { ticker: t, error: `histórico só a partir de ${monthLabel(firstKey)}` };
        return { ticker: t, prices };
      })
    );

    const ok = assetResults.filter((r) => r.prices);
    const skipped = assetResults.filter((r) => r.error);
    if (!ok.length) {
      showToast(skipped[0] ? `${skipped[0].ticker}: ${skipped[0].error}.` : "Não foi possível buscar o histórico.");
      return;
    }

    const part = amount / ok.length;
    const assetCurve = months.map((_, i) =>
      ok.reduce((sum, r) => {
        const p = r.prices[i] || r.prices.slice(0, i + 1).filter(Boolean).pop();
        return sum + (part * p) / r.prices[0];
      }, 0)
    );

    // CDI e inflação: juros compostos mês a mês; Ibovespa: variação do índice
    const compound = (map) => {
      if (!map) return null;
      let acc = amount;
      let lastKey = null;
      const curve = months.map((k, i) => {
        if (i > 0 && map[k] !== undefined) {
          acc *= 1 + map[k] / 100;
          lastKey = k;
        }
        return acc;
      });
      return { curve, lastKey };
    };
    const cdiRes = compound(cdi);
    const ipcaRes = compound(ipca);
    let ibovCurve = null;
    if (ibov) {
      const s = seriesOnMonths(ibov, months, "close");
      if (s[0]) ibovCurve = s.map((v) => (amount * (v || s[0])) / s[0]);
    }

    const label = ok.length === 1 ? ok[0].ticker : `Seus ${ok.length} ativos`;
    const lines = [
      { name: label, curve: assetCurve, color: "#181a20", main: true },
      cdiRes && { name: "CDI", curve: cdiRes.curve, color: "#c49a45" },
      ibovCurve && { name: "Ibovespa", curve: ibovCurve, color: "#16a34a" },
      ipcaRes && { name: "Inflação (IPCA)", curve: ipcaRes.curve, color: "#9ca3af", dashed: true }
    ].filter(Boolean);

    renderSimulationResult({ amount, startKey, months, lines, ok, part, skipped, withDiv, ipcaLast: ipcaRes?.lastKey });
  } catch (e) {
    console.warn("Simulação falhou:", e);
    showToast("Não foi possível simular agora. Tente de novo em instantes.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Simular";
  }
}

function renderSimulationResult({ amount, startKey, months, lines, ok, part, skipped, withDiv, ipcaLast }) {
  const main = lines[0];
  const finalValue = main.curve[main.curve.length - 1];
  const gainPct = (finalValue / amount - 1) * 100;
  document.getElementById("sim-result-label").textContent = `${fmtBRL(amount)} aplicados em ${monthLabel(startKey)} valeriam hoje`;
  const valEl = document.getElementById("sim-result-value");
  valEl.textContent = fmtBRL(finalValue);
  valEl.className = `tool-big-value ${gainPct >= 0 ? "var-up" : "var-down"}`;
  document.getElementById("sim-result-sub").textContent = `${gainPct >= 0 ? "+" : ""}${fmtToolPct(gainPct)} em ${main.name}${withDiv ? ", com dividendos reinvestidos" : ", sem dividendos"}`;

  const finals = lines.map((l) => ({ ...l, final: l.curve[l.curve.length - 1] }));
  const maxFinal = Math.max(...finals.map((l) => l.final));
  let html = finals
    .map((l) => {
      const pct = (l.final / amount - 1) * 100;
      return `
      <div class="tool-compare-row ${l.main ? "is-main" : ""}">
        <div class="tool-compare-top">
          <span class="tool-compare-name"><i style="background:${l.color}"></i>${escapeHtml(l.name)}</span>
          <span class="tool-compare-val">${fmtBRL(l.final)} <span class="${pct >= 0 ? "var-up" : "var-down"}">${pct >= 0 ? "+" : ""}${fmtToolPct(pct)}</span></span>
        </div>
        <div class="tool-bar"><span style="width:${Math.max(2, (l.final / maxFinal) * 100).toFixed(1)}%;background:${l.color}"></span></div>
      </div>`;
    })
    .join("");
  if (ok.length > 1) {
    html += `<div class="tool-subhead">Resultado de cada ativo (${fmtBRL(part)} em cada)</div>`;
    html += ok
      .map((r) => {
        const last = r.prices.filter(Boolean).pop();
        const v = (part * last) / r.prices[0];
        const pct = (v / part - 1) * 100;
        return `<div class="position-row"><div class="pos-left"><span>${escapeHtml(r.ticker)}</span></div><div class="pos-right"><span>${fmtBRL(v)} <span class="${pct >= 0 ? "var-up" : "var-down"}">${pct >= 0 ? "+" : ""}${fmtToolPct(pct)}</span></span></div></div>`;
      })
      .join("");
  }
  document.getElementById("sim-compare-list").innerHTML = html;

  // Gráfico
  const canvas = document.getElementById("sim-chart");
  if (canvas && typeof Chart !== "undefined") {
    Chart.getChart(canvas)?.destroy();
    const longRange = months.length > 30;
    state.charts.simTool = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: months.map((k) => (longRange ? k.slice(0, 4) : monthLabel(k))),
        datasets: lines.map((l) => ({
          label: l.name,
          data: l.curve,
          borderColor: l.color,
          borderWidth: l.main ? 2.2 : 1.6,
          borderDash: l.dashed ? [5, 4] : [],
          pointRadius: 0,
          pointHoverRadius: 3,
          tension: 0.15,
          fill: false
        }))
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => monthLabel(months[items[0].dataIndex]),
              label: (item) => `${item.dataset.label}: ${fmtBRL(item.raw)}`
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 6, maxRotation: 0, color: "#6b7280", font: { size: 10 } } },
          y: { position: "right", grid: { color: "rgba(229, 231, 235, 0.7)" }, ticks: { maxTicksLimit: 5, color: "#6b7280", font: { size: 10 }, callback: (v) => (v > 0 ? mktFmtMoney(v).replace(" mil", "k") : "R$ 0") } }
        }
      }
    });
    document.getElementById("sim-chart-legend").innerHTML = lines
      .map((l) => `<span><i style="background:${l.color}"></i>${escapeHtml(l.name)}</span>`)
      .join("");
  }

  const notes = [
    "Rentabilidade bruta: sem imposto de renda, taxas e custos de corretagem.",
    withDiv ? "Com dividendos: usa o preço ajustado (proventos reinvestidos no próprio ativo)." : "Sem dividendos: considera só a variação do preço.",
    "Fontes: Yahoo Finance (ativos e Ibovespa), Banco Central (CDI) e IBGE (IPCA).",
    ipcaLast ? `Inflação considerada até ${monthLabel(ipcaLast)} (último IPCA divulgado).` : "",
    skipped.length ? `Ficaram de fora: ${skipped.map((s) => `${s.ticker} (${s.error})`).join(", ")}.` : "",
    "Resultados passados não garantem resultados futuros."
  ].filter(Boolean);
  document.getElementById("sim-notes").textContent = notes.join(" ");
  document.getElementById("sim-result").classList.remove("hidden");
  document.getElementById("sim-result").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- Comparador de renda fixa ---------- */
const IOF_TABLE = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3, 0];
const irRateFor = (days) => (days <= 180 ? 22.5 : days <= 360 ? 20 : days <= 720 ? 17.5 : 15);
const fmtRateInput = (v) => (Number.isFinite(v) && v > 0 ? mktNum(v, 2) : "");

function openRendaFixaTool(returnTo = "insights") {
  state.toolReturnView = returnTo;
  const setIfEmpty = (id, v) => {
    const el = document.getElementById(id);
    if (el && !el.value && v) el.value = v;
  };
  setIfEmpty("rf-cdi", fmtRateInput(state.macro.cdi));
  setIfEmpty("rf-selic", fmtRateInput(state.macro.selic));
  setIfEmpty("rf-pre", fmtRateInput(mktPanel.data.DIFUT?.value || mktTesouroNow(MKT_INDICATORS.DIFUT)));
  setIfEmpty("rf-real", fmtRateInput(mktPanel.data.JUROREAL?.value || mktTesouroNow(MKT_INDICATORS.JUROREAL)));
  setIfEmpty("rf-ipca", fmtRateInput(mktPanel.data.IPCA?.value || state.macro.ipca));
  setIfEmpty("rf-tr", "0,17");
  // TR do mês (Banco Central, série 226) para a poupança
  fetchBcbRange(226, Date.now() - 20 * 86400000)
    .then((pts) => {
      const v = pts[pts.length - 1]?.[1];
      const el = document.getElementById("rf-tr");
      if (el && Number.isFinite(v) && el.dataset.touched !== "1") el.value = mktNum(v, 4);
    })
    .catch(() => {});
  if (!mktPanel.data.DIFUT || !mktPanel.data.JUROREAL) {
    refreshMarketPanelData().then(() => {
      setIfEmpty("rf-pre", fmtRateInput(mktPanel.data.DIFUT?.value));
      setIfEmpty("rf-real", fmtRateInput(mktPanel.data.JUROREAL?.value));
    });
  }
  document.getElementById("rf-result").classList.add("hidden");
  switchActiveView("tool-renda-fixa");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function runRendaFixa() {
  const amount = parsePtNumber(document.getElementById("rf-amount").value);
  const term = Math.max(1, parseInt(document.getElementById("rf-term").value, 10) || 1);
  const unit = document.getElementById("rf-term-unit").value;
  if (!(amount > 0)) {
    showToast("Informe o valor aplicado.");
    return;
  }
  const days = unit === "dias" ? term : unit === "meses" ? Math.round(term * 30.4375) : Math.round(term * 365);
  const years = days / 365;
  const num = (id) => parsePtNumber(document.getElementById(id).value);
  const cdi = num("rf-cdi");
  const selic = num("rf-selic");
  const cdbPct = num("rf-cdb");
  const lciPct = num("rf-lci");
  const pre = num("rf-pre");
  const real = num("rf-real");
  const ipca = num("rf-ipca");
  const tr = num("rf-tr");
  if (!(cdi > 0) || !(selic > 0)) {
    showToast("Informe o CDI e a Selic nas taxas usadas.");
    return;
  }

  // % do CDI: aplica o percentual sobre a taxa diária (como os bancos calculam)
  const pctOfCdi = (pct) => Math.pow(1 + (Math.pow(1 + cdi / 100, 1 / 252) - 1) * (pct / 100), 252) - 1;
  const irPct = irRateFor(days);
  const iofPct = days < 30 ? IOF_TABLE[Math.max(0, days - 1)] : 0;

  const build = ({ name, annual, taxed, custody = 0, custodyFreeUpTo = 0, tag, note }) => {
    let gross = amount * Math.pow(1 + annual, years);
    if (custody > 0) {
      const base = Math.max(0, amount - custodyFreeUpTo) / amount;
      gross -= gross * base * (1 - Math.pow(1 - custody, years));
    }
    let gain = gross - amount;
    let tax = 0;
    if (gain > 0 && taxed) {
      const iof = gain * (iofPct / 100);
      tax = iof + (gain - iof) * (irPct / 100);
    }
    const net = amount + gain - tax;
    const netPct = (net / amount - 1) * 100;
    const netAnnual = (Math.pow(net / amount, 1 / years) - 1) * 100;
    return { name, net, netPct, netAnnual, tax, tag, note };
  };

  const taxTag = `IR ${mktNum(irPct, 1).replace(",0", "")}%${iofPct ? ` + IOF ${iofPct}%` : ""}`;
  const products = [];

  // Poupança: 0,5% ao mês + TR com Selic acima de 8,5%; senão 70% da Selic + TR. Só rende mês completo.
  const poupMonthly = selic > 8.5 ? 0.005 + tr / 100 : Math.pow(1 + (selic * 0.7) / 100, 1 / 12) - 1 + tr / 100;
  const fullMonths = Math.floor(days / 30.4375);
  const poupNet = amount * Math.pow(1 + poupMonthly, fullMonths);
  products.push({
    name: "Poupança",
    net: poupNet,
    netPct: (poupNet / amount - 1) * 100,
    netAnnual: (Math.pow(poupNet / amount, 1 / years) - 1) * 100,
    tax: 0,
    tag: "Isenta de IR",
    note: fullMonths < 1 ? "Rende só a cada mês completo" : ""
  });
  if (cdbPct > 0) products.push(build({ name: `CDB ${mktNum(cdbPct, 0)}% do CDI`, annual: pctOfCdi(cdbPct), taxed: true, tag: taxTag }));
  // LCI/LCA têm carência mínima de 90 dias: em prazos menores não dá para resgatar, então fica fora da comparação
  if (lciPct > 0 && days >= 90)
    products.push(build({ name: `LCI/LCA ${mktNum(lciPct, 0)}% do CDI`, annual: pctOfCdi(lciPct), taxed: false, tag: "Isenta de IR" }));
  products.push(build({ name: "Tesouro Selic", annual: selic / 100, taxed: true, custody: 0.002, custodyFreeUpTo: 10000, tag: `${taxTag} · custódia 0,20% a.a. acima de R$ 10 mil` }));
  if (pre > 0) products.push(build({ name: `Prefixado ${mktNum(pre, 2)}% a.a.`, annual: pre / 100, taxed: true, custody: 0.002, tag: `${taxTag} · custódia 0,20% a.a. (Tesouro)` }));
  if (real > 0 && ipca > 0)
    products.push(build({ name: `IPCA + ${mktNum(real, 2)}%`, annual: (1 + ipca / 100) * (1 + real / 100) - 1, taxed: true, custody: 0.002, tag: `${taxTag} · custódia 0,20% a.a. (Tesouro)` }));

  products.sort((a, b) => b.net - a.net);
  const maxGain = Math.max(...products.map((p) => p.net - amount), 0.01);
  document.getElementById("rf-result-sub").textContent = `${fmtBRL(amount)} por ${term} ${unit === "dias" ? (term === 1 ? "dia" : "dias") : unit === "meses" ? (term === 1 ? "mês" : "meses") : term === 1 ? "ano" : "anos"} (${days} dias corridos)`;
  document.getElementById("rf-result-list").innerHTML = products
    .map(
      (p, i) => `
      <div class="tool-compare-row ${i === 0 ? "is-main" : ""}">
        <div class="tool-compare-top">
          <span class="tool-compare-name">${i === 0 ? '<span class="tool-best-pill">Melhor</span>' : ""}${escapeHtml(p.name)}</span>
          <span class="tool-compare-val sensitive-val">${fmtBRL(p.net)}</span>
        </div>
        <div class="tool-bar"><span style="width:${Math.max(2, ((p.net - amount) / maxGain) * 100).toFixed(1)}%"></span></div>
        <div class="tool-compare-meta">
          <span>${escapeHtml(p.tag)}${p.note ? ` · ${escapeHtml(p.note)}` : ""}</span>
          <span class="var-up">+${fmtToolPct(p.netPct)} líquido · ${fmtToolPct(p.netAnnual)} a.a.</span>
        </div>
      </div>`
    )
    .join("");
  document.getElementById("rf-notes").textContent =
    (lciPct > 0 && days < 90 ? "LCI/LCA não entram em prazos menores que 90 dias (carência mínima). " : "") +
    "Simulação com as taxas de hoje mantidas durante todo o prazo. IR regressivo: 22,5% até 180 dias, 20% até 360, 17,5% até 720 e 15% acima disso; IOF só nos primeiros 30 dias. " +
    "Taxas de referência: CDI, Selic e IPCA do Banco Central; prefixado e IPCA+ do Tesouro Direto. Bancos podem pagar taxas diferentes.";
  document.getElementById("rf-result").classList.remove("hidden");
  document.getElementById("rf-result").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- Calculadoras novas ---------- */
function calculateMeta() {
  const target = parsePtNumber(document.getElementById("mt-target").value);
  const initial = Math.max(0, parsePtNumber(document.getElementById("mt-initial").value));
  const monthly = Math.max(0, parsePtNumber(document.getElementById("mt-monthly").value));
  const rate = Math.max(0, parsePtNumber(document.getElementById("mt-rate").value));
  const resBox = document.getElementById("mt-result-card");
  if (!(target > 0)) {
    showToast("Informe a sua meta.");
    return;
  }
  if (initial >= target) {
    resBox.innerHTML = `<p class="muted-sub">Você já atingiu a meta de ${fmtBRL(target)}.</p>`;
    resBox.classList.remove("hidden");
    return;
  }
  if (monthly <= 0 && rate <= 0) {
    showToast("Informe o aporte mensal ou a rentabilidade.");
    return;
  }
  const r = Math.pow(1 + rate / 100, 1 / 12) - 1;
  let balance = initial;
  let months = 0;
  while (balance < target && months < 1200) {
    balance = balance * (1 + r) + monthly;
    months++;
  }
  if (months >= 1200) {
    resBox.innerHTML = `<p class="muted-sub">Com esses valores levaria mais de 100 anos. Aumente o aporte ou a rentabilidade.</p>`;
    resBox.classList.remove("hidden");
    return;
  }
  const y = Math.floor(months / 12);
  const m = months % 12;
  const timeText = y > 0 ? `${y} ${y === 1 ? "ano" : "anos"}${m ? ` e ${m} ${m === 1 ? "mês" : "meses"}` : ""}` : `${m} ${m === 1 ? "mês" : "meses"}`;
  const invested = initial + monthly * months;
  const when = new Date();
  when.setMonth(when.getMonth() + months);
  resBox.innerHTML = `
    <span class="kpi-label">Tempo para chegar a ${fmtBRL(target)}</span>
    <div class="calc-result-highlight">${timeText}</div>
    <div class="position-row"><div class="pos-left"><span>Previsão</span></div><div class="pos-right"><span>${when.toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}</span></div></div>
    <div class="position-row"><div class="pos-left"><span>Total investido</span></div><div class="pos-right"><span>${fmtBRL(invested)}</span></div></div>
    <div class="position-row"><div class="pos-left"><span>Total em juros</span></div><div class="pos-right"><span class="var-up">${fmtBRL(Math.max(0, balance - invested))}</span></div></div>`;
  resBox.classList.remove("hidden");
}

function renderRendaDividendosHint() {
  const el = document.getElementById("rd-portfolio-hint");
  if (!el) return;
  try {
    const pos = getEnrichedPositions();
    const annual = pos.reduce((a, p) => a + (p.estDividend || 0), 0);
    const total = pos.reduce((a, p) => a + (p.currentTotal || 0), 0);
    if (annual > 0 && total > 0) {
      el.innerHTML = `Sua carteira hoje: cerca de <span class="sensitive-val">${fmtBRL(annual / 12)}</span>/mês em proventos (DY médio de ${fmtToolPct((annual / total) * 100)}).`;
      return;
    }
  } catch (e) {}
  el.textContent = "";
}

function calculateRendaDividendos() {
  const dy = parsePtNumber(document.getElementById("rd-dy").value);
  const resBox = document.getElementById("rd-result-card");
  if (!(dy > 0)) {
    showToast("Informe o dividend yield.");
    return;
  }
  if ((state.rdCalcMode || "preciso") === "preciso") {
    const income = parsePtNumber(document.getElementById("rd-income").value);
    if (!(income > 0)) {
      showToast("Informe a renda mensal desejada.");
      return;
    }
    const capital = (income * 12) / (dy / 100);
    resBox.innerHTML = `
      <span class="kpi-label">Patrimônio necessário para ${fmtBRL(income)} por mês</span>
      <div class="calc-result-highlight">${fmtBRL(capital)}</div>
      <div class="position-row"><div class="pos-left"><span>Renda por ano</span></div><div class="pos-right"><span>${fmtBRL(income * 12)}</span></div></div>
      <p class="muted-sub" style="margin-top:8px;">Com dividend yield médio de ${fmtToolPct(dy)} ao ano. Proventos variam de um ano para outro.</p>`;
  } else {
    const capital = parsePtNumber(document.getElementById("rd-capital").value);
    if (!(capital > 0)) {
      showToast("Informe o patrimônio investido.");
      return;
    }
    const annual = capital * (dy / 100);
    resBox.innerHTML = `
      <span class="kpi-label">Renda estimada com ${fmtBRL(capital)}</span>
      <div class="calc-result-highlight">${fmtBRL(annual / 12)} / mês</div>
      <div class="position-row"><div class="pos-left"><span>Renda por ano</span></div><div class="pos-right"><span>${fmtBRL(annual)}</span></div></div>
      <p class="muted-sub" style="margin-top:8px;">Com dividend yield médio de ${fmtToolPct(dy)} ao ano. Proventos variam de um ano para outro.</p>`;
  }
  resBox.classList.remove("hidden");
}

function initInsightsToolsListeners() {
  const track = document.getElementById("tools-carousel-track");
  track?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tool-open]");
    if (!btn) return;
    INSIGHTS_TOOLS.find((t) => t.key === btn.getAttribute("data-tool-open"))?.open();
  });
  let scrollTimer = null;
  track?.addEventListener(
    "scroll",
    () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
        if (i !== toolsCarousel.index) {
          toolsCarousel.index = i;
          updateToolsCarouselCount();
        }
      }, 80);
    },
    { passive: true }
  );
  ["pointerdown", "touchstart"].forEach((ev) => track?.addEventListener(ev, () => (toolsCarousel.lastTouch = Date.now()), { passive: true }));
  document.getElementById("tools-carousel-prev")?.addEventListener("click", () => {
    toolsCarousel.lastTouch = Date.now();
    goToToolSlide(toolsCarousel.index - 1);
  });
  document.getElementById("tools-carousel-next")?.addEventListener("click", () => {
    toolsCarousel.lastTouch = Date.now();
    goToToolSlide(toolsCarousel.index + 1);
  });
  document.getElementById("tools-carousel-pause")?.addEventListener("click", (e) => {
    toolsCarousel.paused = !toolsCarousel.paused;
    const btn = e.currentTarget;
    btn.setAttribute("aria-label", toolsCarousel.paused ? "Continuar" : "Pausar");
    btn.innerHTML = toolsCarousel.paused
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7 5 19 12 7 19 7 5"></polygon></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="9" y1="6" x2="9" y2="18"></line><line x1="15" y1="6" x2="15" y2="18"></line></svg>';
  });
  window.addEventListener("resize", () => {
    if (track) track.scrollLeft = track.clientWidth * toolsCarousel.index;
  });

  // Simulador
  const backToTools = () => {
    const back = state.toolReturnView || "insights";
    if (back === "insights") renderInsightsHub();
    switchActiveView(back);
  };
  document.getElementById("btn-back-from-simulator")?.addEventListener("click", backToTools);
  document.getElementById("btn-back-from-renda-fixa")?.addEventListener("click", backToTools);
  document.querySelectorAll("[data-sim-source]").forEach((b) =>
    b.addEventListener("click", () => {
      simState.source = b.getAttribute("data-sim-source");
      document.querySelectorAll("[data-sim-source]").forEach((x) => x.classList.toggle("active", x === b));
      simState.tickers = simState.source === "carteira" ? simPortfolioTickers() : [];
      renderSimChips();
      if (simState.source === "escolher") document.getElementById("sim-ticker-input")?.focus();
    })
  );
  const tickerInput = document.getElementById("sim-ticker-input");
  tickerInput?.addEventListener("input", () => renderSimSuggestions(tickerInput.value));
  tickerInput?.addEventListener("blur", () => setTimeout(() => document.getElementById("sim-suggestions")?.classList.add("hidden"), 150));
  tickerInput?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const first = document.querySelector("#sim-suggestions:not(.hidden) [data-sim-pick]");
    const t = first ? first.getAttribute("data-sim-pick") : tickerInput.value.trim().toUpperCase();
    if (/^[A-Z0-9.\-]{2,12}$/i.test(t)) {
      addSimTicker(t);
      tickerInput.value = "";
      document.getElementById("sim-suggestions").classList.add("hidden");
    }
  });
  document.getElementById("sim-suggestions")?.addEventListener("mousedown", (e) => {
    const item = e.target.closest("[data-sim-pick]");
    if (!item) return;
    e.preventDefault();
    addSimTicker(item.getAttribute("data-sim-pick"));
    tickerInput.value = "";
    document.getElementById("sim-suggestions").classList.add("hidden");
  });
  document.getElementById("sim-chips")?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-sim-remove]");
    if (!rm) return;
    simState.tickers = simState.tickers.filter((t) => t !== rm.getAttribute("data-sim-remove"));
    renderSimChips();
  });
  document.getElementById("btn-run-sim")?.addEventListener("click", runSimulation);

  // Renda fixa
  document.getElementById("rf-tr")?.addEventListener("input", (e) => (e.target.dataset.touched = "1"));
  document.getElementById("btn-run-rf")?.addEventListener("click", runRendaFixa);

  // Calculadoras novas
  document.getElementById("btn-calc-mt")?.addEventListener("click", calculateMeta);
  document.getElementById("btn-calc-rd")?.addEventListener("click", calculateRendaDividendos);
  initInsightsToolsPhase3();
  document.querySelectorAll("[data-rd-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      state.rdCalcMode = b.getAttribute("data-rd-mode");
      document.querySelectorAll("[data-rd-mode]").forEach((x) => x.classList.toggle("active", x === b));
      document.getElementById("rd-group-income").classList.toggle("hidden", state.rdCalcMode !== "preciso");
      document.getElementById("rd-group-capital").classList.toggle("hidden", state.rdCalcMode !== "recebo");
      document.getElementById("rd-result-card").classList.add("hidden");
    })
  );
}

/* =====================================================================
   FASE 3: Radar de dividendos, Comparar empresas e Próximos balanços
   ===================================================================== */

// Fundamentos completos (servidor de dados), em lotes de 10 e guardados por 6 horas
const FUND_FULL_CACHE_KEY = "investe_fund_full_v1";
const FUND_FULL_TTL_MS = 6 * 60 * 60 * 1000;
const fundFull = (() => {
  try {
    return JSON.parse(localStorage.getItem(FUND_FULL_CACHE_KEY) || "{}") || {};
  } catch (e) {
    return {};
  }
})();

async function fetchFundamentalsBatch(tickers) {
  const out = {};
  const need = [];
  tickers.forEach((t) => {
    const c = fundFull[t];
    if (c?.data && Date.now() - c.at < FUND_FULL_TTL_MS) out[t] = c.data;
    else need.push(t);
  });
  if (!hasDataProxy() || !need.length) return out;
  const pairs = need.map((t) => ({ t, s: yahooSymbolFor(t, getAssetInfo(t).type) })).filter((p) => p.s);
  for (let i = 0; i < pairs.length; i += 10) {
    const batch = pairs.slice(i, i + 10);
    const j = await proxyFetch("/fundamentals", { symbols: batch.map((p) => p.s).join(",") }, 30000);
    batch.forEach((p) => {
      const f = j?.results?.[p.s];
      if (f && f.price > 0) {
        out[p.t] = f;
        fundFull[p.t] = { at: Date.now(), data: f };
      }
    });
  }
  // Guarda só os 80 mais recentes
  const keep = Object.entries(fundFull).sort((a, b) => b[1].at - a[1].at).slice(0, 80);
  safeLocalSet(FUND_FULL_CACHE_KEY, JSON.stringify(Object.fromEntries(keep)));
  return out;
}

// Campo de busca com chips, reaproveitado pelo Radar e pelo Comparar
function createTickerPicker({ input, suggest, chips, max, filter, emptyText }) {
  const picker = { list: [] };
  const inputEl = document.getElementById(input);
  const suggestEl = document.getElementById(suggest);
  const chipsEl = document.getElementById(chips);
  picker.render = () => {
    chipsEl.innerHTML = picker.list.length
      ? picker.list
          .map((t) => `<span class="sim-chip">${escapeHtml(t)}<button type="button" data-pick-remove="${escapeHtml(t)}" aria-label="Remover ${escapeHtml(t)}">×</button></span>`)
          .join("")
      : `<span class="ins-card-sub">${typeof emptyText === "function" ? emptyText() : emptyText}</span>`;
  };
  picker.set = (list) => {
    picker.list = [...new Set(list.map((t) => String(t).toUpperCase()))].slice(0, max);
    picker.render();
  };
  picker.add = (t) => {
    const tk = String(t || "").toUpperCase();
    if (!tk || picker.list.includes(tk)) return;
    if (picker.list.length >= max) {
      showToast(`No máximo ${max} ativos.`);
      return;
    }
    picker.list.push(tk);
    picker.render();
  };
  const hide = () => suggestEl.classList.add("hidden");
  inputEl?.addEventListener("input", () => {
    const q = inputEl.value.trim();
    if (q.length < 2) return hide();
    const matches = searchAssets(q, { limit: 8 }).filter((m) => filter(m.type, m.ticker));
    if (!matches.length) return hide();
    suggestEl.innerHTML = matches
      .map(
        (m) => `<div class="suggestion-item" data-pick="${escapeHtml(m.ticker)}"><span>${escapeHtml(m.ticker)} • ${escapeHtml(m.name || "")}</span><span class="muted-sub">${escapeHtml(m.type || "")}</span></div>`
      )
      .join("");
    suggestEl.classList.remove("hidden");
  });
  inputEl?.addEventListener("blur", () => setTimeout(hide, 150));
  inputEl?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const first = suggestEl.classList.contains("hidden") ? null : suggestEl.querySelector("[data-pick]");
    const t = first ? first.getAttribute("data-pick") : inputEl.value.trim().toUpperCase();
    if (/^[A-Z0-9.\-]{2,12}$/i.test(t)) {
      picker.add(t);
      inputEl.value = "";
      hide();
    }
  });
  suggestEl?.addEventListener("mousedown", (e) => {
    const item = e.target.closest("[data-pick]");
    if (!item) return;
    e.preventDefault();
    picker.add(item.getAttribute("data-pick"));
    inputEl.value = "";
    hide();
  });
  chipsEl?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-pick-remove]");
    if (!rm) return;
    picker.list = picker.list.filter((t) => t !== rm.getAttribute("data-pick-remove"));
    picker.render();
  });
  return picker;
}

function portfolioTickersOf(types) {
  try {
    return getConsolidatedPositions()
      .filter((p) => types.includes(p.type) && !isTesouroTicker(p.ticker))
      .sort((a, b) => (b.totalCost || 0) - (a.totalCost || 0))
      .map((p) => p.ticker);
  } catch (e) {
    return [];
  }
}

/* ---------- Radar de dividendos ---------- */
const RADAR_TYPES = ["Ações", "FIIs", "ETFs", "BDRs", "Stocks / Internacional"];
const MONTHS_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
let radarPicker = null;
let radarSource = "carteira";

function openRadarTool(returnTo = "insights") {
  state.toolReturnView = returnTo;
  radarSource = "carteira";
  document.querySelectorAll("[data-radar-source]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-radar-source") === "carteira"));
  radarPicker.set(portfolioTickersOf(RADAR_TYPES));
  document.getElementById("radar-result").classList.add("hidden");
  switchActiveView("tool-radar");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (radarPicker.list.length) runRadar();
}

function loadDividendEvents(ticker) {
  return toolCached(`div5:${ticker}`, async () => {
    const info = simYahooSymbol(ticker);
    if (!info) return null;
    const r = await fetchYahooChart(info.symbol, "range=5y&interval=1mo&events=div", 15000);
    if (!r) return null;
    return Object.values(r.events?.dividends || {})
      .map((d) => ({ t: d.date * 1000, v: Number(d.amount) || 0 }))
      .sort((a, b) => a.t - b.t);
  });
}

async function runRadar() {
  const tickers = radarPicker.list.slice();
  if (!tickers.length) {
    showToast("Escolha pelo menos um ativo.");
    return;
  }
  const btn = document.getElementById("btn-run-radar");
  btn.disabled = true;
  btn.textContent = "Buscando proventos…";
  try {
    const since = Date.now() - 5 * 365.25 * 86400000;
    const results = await Promise.all(
      tickers.map(async (t) => {
        const events = await loadDividendEvents(t).catch(() => null);
        if (!events) return { ticker: t, error: true };
        const byMonth = Array.from({ length: 12 }, () => new Map()); // mês -> ano -> valor
        let last12 = 0;
        events
          .filter((e) => e.t >= since)
          .forEach((e) => {
            const d = new Date(e.t);
            const m = d.getUTCMonth();
            const y = d.getUTCFullYear();
            byMonth[m].set(y, (byMonth[m].get(y) || 0) + e.v);
            if (e.t >= Date.now() - 365 * 86400000) last12 += e.v;
          });
        return { ticker: t, byMonth, last12, count: events.filter((e) => e.t >= since).length };
      })
    );
    renderRadarResult(results);
  } finally {
    btn.disabled = false;
    btn.textContent = "Abrir o radar";
  }
}

function renderRadarResult(results) {
  const ok = results.filter((r) => !r.error);
  const curr = (t) => (isUsdType(getAssetInfo(t).type) ? "US$" : "R$");
  const head = `<div class="radar-row radar-head"><span class="radar-ticker"></span>${MONTHS_SHORT.map((m) => `<span class="radar-cell-h">${m}</span>`).join("")}<span class="radar-total">12 meses</span></div>`;
  const rows = results
    .map((r) => {
      if (r.error)
        return `<div class="radar-row"><span class="radar-ticker">${escapeHtml(r.ticker)}</span><span class="radar-missing">Sem histórico de proventos disponível</span></div>`;
      const cells = r.byMonth
        .map((years, m) => {
          const n = Math.min(5, years.size);
          const detail = [...years.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([y, v]) => `${y}: ${curr(r.ticker)} ${mktNum(v, v < 0.1 ? 4 : 2)}`)
            .join(" · ");
          return `<span class="radar-cell lv${n}" title="${MONTHS_SHORT[m]} — ${n ? `pagou em ${n} de 5 anos (${detail})` : "nenhum provento"}">${n || ""}</span>`;
        })
        .join("");
      return `<div class="radar-row"><span class="radar-ticker">${escapeHtml(r.ticker)}</span>${cells}<span class="radar-total">${r.last12 > 0 ? `${curr(r.ticker)} ${mktNum(r.last12, 2)}` : "—"}</span></div>`;
    })
    .join("");
  document.getElementById("radar-grid").innerHTML = head + rows;

  // Resumo: meses em que algum ativo costuma pagar (3+ anos em 5)
  const summary = MONTHS_SHORT.map((m, i) => {
    const payers = ok.filter((r) => r.byMonth[i].size >= 3).map((r) => r.ticker);
    return { m, payers };
  });
  const monthsWith = summary.filter((s) => s.payers.length).length;
  document.getElementById("radar-summary").innerHTML =
    `<p class="radar-summary-lead">${monthsWith ? `Proventos prováveis em <b>${monthsWith} de 12 meses</b>.` : "Nenhum mês com pagamento frequente."}</p>` +
    summary
      .map(
        (s) => `
      <div class="radar-sum-row ${s.payers.length ? "" : "empty"}">
        <span class="radar-sum-month">${s.m}</span>
        <span class="radar-sum-list">${s.payers.length ? s.payers.map(escapeHtml).join(", ") : "sem pagamento frequente"}</span>
      </div>`
      )
      .join("");
  document.getElementById("radar-notes").textContent =
    "Meses pela data com (data ex) informada pelo Yahoo Finance, nos últimos 5 anos; o pagamento costuma cair semanas depois. Os valores são por ação ou cota. Proventos passados não garantem pagamentos futuros.";
  document.getElementById("radar-result").classList.remove("hidden");
}

/* ---------- Comparar empresas ---------- */
const CMP_TYPES = ["Ações", "BDRs", "Stocks / Internacional", "FIIs"];
const CMP_COLORS = ["#181a20", "#c49a45", "#16a34a", "#6b7280"];
let cmpPicker = null;
let cmpSource = "carteira";
let cmpLast = null;

function cmpSectorCompanies() {
  const list = [];
  ASSET_CATALOG.filter((a) => a.type === "Ações").forEach((a) => list.push({ ticker: a.ticker, sector: a.sector, cap: (a.marketCapB || 0) * 1e9 }));
  (RANKING_EXTRA_UNIVERSE["Ações"] || []).forEach((t) => {
    if (list.some((x) => x.ticker === t)) return;
    const f = rankingData.byTicker[t]?.data;
    if (f) list.push({ ticker: t, sector: YAHOO_SECTOR_PT[f.sector] || f.sector, cap: f.marketCap || 0 });
  });
  return list.filter((x) => x.sector && x.sector !== "—");
}

function fillCmpSectors() {
  const sel = document.getElementById("cmp-sector");
  if (!sel) return;
  const current = sel.value;
  const sectors = [...new Set(cmpSectorCompanies().map((x) => x.sector))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  sel.innerHTML = sectors.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
  if (current && sectors.includes(current)) sel.value = current;
}

function applyCmpSector() {
  const sector = document.getElementById("cmp-sector").value;
  // Uma classe por empresa (ITUB3 e ITUB4 são a mesma empresa)
  const seen = new Set();
  const top = cmpSectorCompanies()
    .filter((x) => x.sector === sector)
    .sort((a, b) => b.cap - a.cap)
    .filter((x) => {
      const root = x.ticker.slice(0, 4);
      if (seen.has(root)) return false;
      seen.add(root);
      return true;
    })
    .map((x) => x.ticker);
  cmpPicker.set(top.slice(0, 4));
}

function setCmpSource(src) {
  cmpSource = src;
  document.querySelectorAll("[data-cmp-source]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-cmp-source") === src));
  document.getElementById("cmp-sector-group").classList.toggle("hidden", src !== "setor");
  if (src === "carteira") cmpPicker.set(portfolioTickersOf(CMP_TYPES).slice(0, 4));
  else if (src === "setor") {
    fillCmpSectors();
    applyCmpSector();
    // Setores das empresas extras chegam com os dados dos rankings
    ensureRankingData("acoes")?.then?.(() => {
      if (cmpSource !== "setor") return;
      fillCmpSectors();
    });
  } else {
    cmpPicker.set([]);
    document.getElementById("cmp-ticker-input")?.focus();
  }
}

function openCompareTool(returnTo = "insights") {
  state.toolReturnView = returnTo;
  setCmpSource("carteira");
  document.getElementById("cmp-result").classList.add("hidden");
  switchActiveView("tool-compare");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function runCompare() {
  const tickers = cmpPicker.list.slice();
  if (tickers.length < 2) {
    showToast("Escolha pelo menos 2 empresas para comparar.");
    return;
  }
  const btn = document.getElementById("btn-run-compare");
  btn.disabled = true;
  btn.textContent = "Buscando indicadores…";
  try {
    const fund = await fetchFundamentalsBatch(tickers).catch(() => ({}));
    const rows = tickers.map((t) => {
      const info = getAssetInfo(t);
      const f = fund[t];
      const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      // Units (…11) vêm com P/L e P/VP errados do Yahoo: recalcula pela empresa inteira, como nos rankings
      const isUnit = /11$/.test(t) && info.type === "Ações" && f?.marketCap > 0 && f?.netProfit > 0;
      let pl = f ? (f.pl >= 1 ? f.pl : f.marketCap > 0 && f.netProfit > 0 ? f.marketCap / f.netProfit : null) : num(info.pl);
      let pvp = f ? f.pvp : num(info.pvp);
      if (isUnit) {
        pl = f.marketCap / f.netProfit;
        if (f.roe > 0) pvp = f.marketCap / (f.netProfit / (f.roe / 100));
      }
      return {
        ticker: t,
        type: info.type,
        name: f?.name || info.name || t,
        live: Boolean(f),
        price: f?.price || getCurrentQuote(t).price || info.price,
        ret1a: f?.returns?.["1A"] ?? null,
        dy: f ? f.dy : num(info.dy),
        pl,
        pvp,
        roe: f ? f.roe : num(info.roe),
        margin: f ? f.netMargin : num(info.netMargin),
        cap: f ? f.marketCap : info.marketCapB ? info.marketCapB * 1e9 : null,
        growth: f ? f.profitGrowth : num(info.profitGrowth5y),
        growthYears: f?.growthYears || null,
        never: f ? f.neverLostMoney : null,
        earnings: f?.earningsDate || null,
        earningsEst: f?.earningsEstimated || false
      };
    });
    cmpLast = rows;
    renderCompareTable(rows);
    renderCompareChart(state.cmpPeriod || "1A");
    document.getElementById("cmp-notes").textContent =
      (rows.some((r) => !r.live) ? "Empresas sem dados do servidor usam valores de referência do app. " : "") +
      "Indicadores dos últimos 12 meses (Yahoo Finance). P/L e P/VP: quanto menor, mais barato; DY, ROE e margem: quanto maior, melhor. Compare empresas do mesmo setor: bancos, por exemplo, têm margens e P/VP diferentes de varejo.";
    document.getElementById("cmp-result").classList.remove("hidden");
    document.getElementById("cmp-result").scrollIntoView({ behavior: "smooth", block: "start" });
  } finally {
    btn.disabled = false;
    btn.textContent = "Comparar";
  }
}

function renderCompareTable(rows) {
  const fmtP = (v) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${mktNum(v, 2)}%`);
  const fmtX = (v) => (v === null || v === undefined || !Number.isFinite(v) || v <= 0 ? "—" : mktNum(v, 2));
  const money = (r, v) => (v > 0 ? `${isUsdType(r.type) ? "US$" : "R$"} ${mktNum(v, 2)}` : "—");
  const cap = (r, v) => (v > 0 ? mktFmtMoney(v).replace("R$", isUsdType(r.type) ? "US$" : "R$") : "—");
  // best: "max" ou "min" (só positivos); null = sem destaque
  const lines = [
    { label: "Preço", get: (r) => r.price, fmt: money },
    { label: "Dividend yield 12m", get: (r) => r.dy, fmt: (r, v) => fmtP(v), best: "max" },
    { label: "P/L", get: (r) => r.pl, fmt: (r, v) => fmtX(v), best: "min" },
    { label: "P/VP", get: (r) => r.pvp, fmt: (r, v) => fmtX(v), best: "min" },
    { label: "ROE", get: (r) => r.roe, fmt: (r, v) => fmtP(v), best: "max" },
    // Holdings (ex.: ITSA4) têm receita pequena e margem acima de 100%: não entra no destaque
    { label: "Margem líquida", get: (r) => r.margin, fmt: (r, v) => fmtP(v), best: "max", bestLimit: 100 },
    { label: "Crescimento do lucro", get: (r) => r.growth, fmt: (r, v) => (v === null || v === undefined ? "—" : `${fmtP(v)} a.a.`), best: "max", signed: true },
    { label: "Valor de mercado", get: (r) => r.cap, fmt: cap, best: null },
    { label: "Lucro em todos os anos", get: (r) => r.never, fmt: (r, v) => (v === true ? "Sim" : v === false ? "Não" : "—"), best: null },
    {
      label: "Próximo balanço",
      get: (r) => r.earnings,
      fmt: (r, v) => (v ? `${new Date(`${v}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}${r.earningsEst ? " (prev.)" : ""}` : "—"),
      best: null
    }
  ];
  const headCells = rows
    .map((r, i) => `<th><span class="cmp-dot" style="background:${CMP_COLORS[i]}"></span>${escapeHtml(r.ticker)}<small>${escapeHtml(r.name)}</small></th>`)
    .join("");
  const body = lines
    .map((ln) => {
      const vals = rows.map((r) => ln.get(r));
      let bestIdx = -1;
      if (ln.best) {
        const valid = vals.map((v, i) => ({ v, i })).filter((x) => typeof x.v === "number" && Number.isFinite(x.v) && (ln.best === "max" || x.v > 0) && (!ln.bestLimit || x.v <= ln.bestLimit));
        if (valid.length >= 2) bestIdx = valid.reduce((a, b) => (ln.best === "max" ? (b.v > a.v ? b : a) : b.v < a.v ? b : a)).i;
      }
      const cells = rows
        .map((r, i) => {
          const v = vals[i];
          const signClass = ln.signed && typeof v === "number" ? (v >= 0 ? "var-up" : "var-down") : "";
          return `<td class="${i === bestIdx ? "cmp-best" : ""}"><span class="${signClass}">${ln.fmt(r, v)}</span></td>`;
        })
        .join("");
      return `<tr><th scope="row">${ln.label}</th>${cells}</tr>`;
    })
    .join("");
  document.getElementById("cmp-table").innerHTML = `<thead><tr><th></th>${headCells}</tr></thead><tbody>${body}</tbody>`;
}

async function renderCompareChart(period) {
  state.cmpPeriod = period;
  document.querySelectorAll("[data-cmp-period]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-cmp-period") === period));
  const rows = cmpLast || [];
  const query = period === "5A" ? "range=5y&interval=1wk" : "range=1y&interval=1d";
  const series = await Promise.all(
    rows.map(async (r) => {
      const info = simYahooSymbol(r.ticker);
      if (!info) return null;
      const res = await fetchYahooChart(info.symbol, query, 12000).catch(() => null);
      const pts = yahooPoints(res);
      return pts.length > 1 ? pts : null;
    })
  );
  if (state.cmpPeriod !== period) return;
  // Datas em comum (por dia) e base 100 no primeiro dia
  const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
  const valid = series.map((s, i) => ({ s, i })).filter((x) => x.s);
  if (!valid.length) return;
  const allDays = [...new Set(valid.flatMap((x) => x.s.map(([t]) => dayKey(t))))].sort();
  const datasets = valid.map(({ s, i }) => {
    const map = new Map(s.map(([t, v]) => [dayKey(t), v]));
    let last = null;
    const filled = allDays.map((d) => (map.has(d) ? (last = map.get(d)) : last));
    const base = filled.find((v) => v);
    return {
      label: rows[i].ticker,
      data: filled.map((v) => (v && base ? (v / base) * 100 : null)),
      borderColor: CMP_COLORS[i],
      borderWidth: i === 0 ? 2.2 : 1.7,
      pointRadius: 0,
      pointHoverRadius: 3,
      tension: 0.15,
      spanGaps: true
    };
  });
  const canvas = document.getElementById("cmp-chart");
  if (!canvas || typeof Chart === "undefined") return;
  Chart.getChart(canvas)?.destroy();
  state.charts.cmpTool = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: { labels: allDays.map((d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("pt-BR", period === "5A" ? { month: "short", year: "2-digit", timeZone: "UTC" } : { day: "2-digit", month: "2-digit", timeZone: "UTC" })), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${item.raw >= 100 ? "+" : ""}${mktNum(item.raw - 100, 2)}%` } }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 6, maxRotation: 0, color: "#6b7280", font: { size: 10 } } },
        y: { position: "right", grid: { color: "rgba(229, 231, 235, 0.7)" }, ticks: { maxTicksLimit: 5, color: "#6b7280", font: { size: 10 }, callback: (v) => `${v >= 100 ? "+" : ""}${mktNum(v - 100, 0)}%` } }
      }
    }
  });
  document.getElementById("cmp-chart-legend").innerHTML = valid
    .map(({ i }) => {
      const d = datasets.find((x) => x.label === rows[i].ticker).data;
      const lastV = [...d].reverse().find((v) => v !== null);
      const pct = lastV - 100;
      return `<span><i style="background:${CMP_COLORS[i]}"></i>${escapeHtml(rows[i].ticker)} <b class="${pct >= 0 ? "var-up" : "var-down"}">${pct >= 0 ? "+" : ""}${mktNum(pct, 2)}%</b></span>`;
    })
    .join("");
}

/* ---------- Próximos balanços (Agenda) ---------- */
let earningsRenderToken = 0;
async function renderAgendaEarnings() {
  const box = document.getElementById("agenda-earnings-list");
  if (!box) return;
  const token = ++earningsRenderToken;
  const types = ["Ações", "BDRs", "Stocks / Internacional"];
  let tickers = portfolioTickersOf(types);
  (state.favorites || []).forEach((t) => {
    const tk = String(t).toUpperCase();
    if (types.includes(getAssetInfo(tk).type) && !tickers.includes(tk)) tickers.push(tk);
  });
  tickers = tickers.slice(0, 20);
  if (!tickers.length) {
    box.innerHTML = `<p class="ins-card-sub">Adicione ações à carteira ou aos favoritos para ver as datas de balanço.</p>`;
    return;
  }
  if (!hasDataProxy()) {
    box.innerHTML = `<p class="ins-card-sub">As datas de balanço precisam do servidor de dados.</p>`;
    return;
  }
  box.innerHTML = `<p class="ins-card-sub">Buscando datas…</p>`;
  const fund = await fetchFundamentalsBatch(tickers).catch(() => ({}));
  if (token !== earningsRenderToken) return;
  const today = localISODate();
  const withDate = [];
  const without = [];
  tickers.forEach((t) => {
    const d = fund[t]?.earningsDate;
    if (d && d >= today) withDate.push({ t, d, est: fund[t].earningsEstimated, name: fund[t].name || getAssetInfo(t).name });
    else without.push(t);
  });
  withDate.sort((a, b) => a.d.localeCompare(b.d));
  box.innerHTML =
    withDate
      .map((e) => {
        const dt = new Date(`${e.d}T12:00:00Z`);
        const days = Math.round((Date.parse(`${e.d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
        return `
        <button type="button" class="mkt-mover-row" data-earn-ticker="${escapeHtml(e.t)}">
          <span class="earn-date"><b>${dt.toLocaleDateString("pt-BR", { day: "2-digit", timeZone: "UTC" })}</b>${dt.toLocaleDateString("pt-BR", { month: "short", timeZone: "UTC" }).replace(".", "")}</span>
          <span class="mkt-mover-text">
            <span class="mkt-mover-ticker">${escapeHtml(e.t)}</span>
            <span class="mkt-mover-name">${escapeHtml(e.name || "")}</span>
          </span>
          <span class="mkt-mover-value ins-card-sub">${days === 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`}${e.est ? " · previsão" : ""}</span>
        </button>`;
      })
      .join("") +
    (without.length
      ? `<p class="ins-card-sub earn-without">Sem data divulgada ainda: ${without.map(escapeHtml).join(", ")}.</p>`
      : "") +
    `<p class="ins-card-sub earn-source">Fonte: Yahoo Finance. "Previsão" = data estimada, ainda não confirmada pela empresa.</p>`;
}

function initInsightsToolsPhase3() {
  radarPicker = createTickerPicker({
    input: "radar-ticker-input",
    suggest: "radar-suggestions",
    chips: "radar-chips",
    max: 15,
    filter: (type, t) => RADAR_TYPES.includes(type) && !isTesouroTicker(t),
    emptyText: () => (radarSource === "carteira" ? "Sua carteira não tem ações ou FIIs. Escolha os ativos." : "Nenhum ativo escolhido.")
  });
  cmpPicker = createTickerPicker({
    input: "cmp-ticker-input",
    suggest: "cmp-suggestions",
    chips: "cmp-chips",
    max: 4,
    filter: (type) => CMP_TYPES.includes(type),
    emptyText: "Escolha de 2 a 4 empresas."
  });
  document.querySelectorAll("[data-radar-source]").forEach((b) =>
    b.addEventListener("click", () => {
      radarSource = b.getAttribute("data-radar-source");
      document.querySelectorAll("[data-radar-source]").forEach((x) => x.classList.toggle("active", x === b));
      radarPicker.set(radarSource === "carteira" ? portfolioTickersOf(RADAR_TYPES) : []);
    })
  );
  document.getElementById("btn-run-radar")?.addEventListener("click", runRadar);
  document.querySelectorAll("[data-cmp-source]").forEach((b) => b.addEventListener("click", () => setCmpSource(b.getAttribute("data-cmp-source"))));
  document.getElementById("cmp-sector")?.addEventListener("change", applyCmpSector);
  document.getElementById("btn-run-compare")?.addEventListener("click", runCompare);
  document.querySelectorAll("[data-cmp-period]").forEach((b) => b.addEventListener("click", () => renderCompareChart(b.getAttribute("data-cmp-period"))));
  document.getElementById("cmp-table")?.addEventListener("click", (e) => {
    const th = e.target.closest("thead th");
    const idx = th ? [...th.parentElement.children].indexOf(th) - 1 : -1;
    if (idx >= 0 && cmpLast?.[idx]) openAssetDetailView(cmpLast[idx].ticker, "tool-compare");
  });
  const back = () => {
    const v = state.toolReturnView || "insights";
    if (v === "insights") renderInsightsHub();
    switchActiveView(v);
  };
  document.getElementById("btn-back-from-radar")?.addEventListener("click", back);
  document.getElementById("btn-back-from-compare")?.addEventListener("click", back);
  document.getElementById("agenda-earnings-list")?.addEventListener("click", (e) => {
    const row = e.target.closest("[data-earn-ticker]");
    if (row) openAssetDetailView(row.getAttribute("data-earn-ticker"), "dividend-agenda");
  });
  initInsidersTool();
  initLibrary();
}

/* =====================================================================
   FASE 4: O que os diretores fizeram (dados abertos da CVM)
   Formulário "Valores mobiliários negociados e detidos" (art. 11 da Res. CVM 44).
   O servidor só repassa o .zip anual (~0,7 MB); a leitura dos ~10 MB de CSV é feita aqui.
   ===================================================================== */
const INSIDER_TYPES = ["Ações"];
const INSIDER_CNPJ_KEY = "investe_cnpj_b3_v1";
const INSIDER_BUY = new Set(["Compra à vista", "Compra à termo", "Compra"]);
const INSIDER_SELL = new Set(["Venda à vista", "Venda à termo", "Venda"]);
const INSIDER_GROUPS = [
  { key: "Controlador ou Vinculado", label: "Controladores" },
  { key: "Conselho de Administração ou Vinculado", label: "Conselho de administração" },
  { key: "Diretor ou Vinculado", label: "Diretoria" },
  { key: "Conselho Fiscal ou Vinculado", label: "Conselho fiscal" },
  { key: "Órgão Estatutário ou Vinculado", label: "Outros órgãos" },
  { key: "", label: "A própria empresa" }
];
const INSIDER_MAX_TRADES = 40;
let insiderPicker = null;
let insiderSource = "carteira";
const vlmoYears = new Map(); // ano -> Promise<Map(cnpj formatado -> dados da empresa)>

const fmtCnpj = (d) => String(d || "").replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
const insiderCargoLabel = (k) => INSIDER_GROUPS.find((g) => g.key === k)?.label || k || "Outros";
const insMoney = (v) => (v >= 1e3 ? mktFmtMoney(v) : `R$ ${mktNum(v || 0, 0)}`);
const fmtShares = (q) => (q >= 1e6 ? `${mktNum(q / 1e6, 1)} mi` : q >= 1e4 ? `${mktNum(q / 1e3, 1)} mil` : mktNum(q, 0));
const insMonthLabel = (k) => `${MONTHS_SHORT[Number(k.slice(5, 7)) - 1]}/${k.slice(2, 4)}`;

// Lê um arquivo de dentro de um .zip (sem biblioteca: diretório central + DecompressionStream)
async function unzipEntry(buf, match) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip inválido");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!match(name)) continue;
    const start = localOff + 30 + dv.getUint16(localOff + 26, true) + dv.getUint16(localOff + 28, true);
    const data = u8.subarray(start, start + csize);
    if (method === 0) return data;
    if (method !== 8 || typeof DecompressionStream === "undefined") throw new Error("descompactação não suportada");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return null;
}

// Guarda, por empresa, a versão mais nova de cada mês e só as compras/vendas de ações e units dela mesma
function parseVlmo(text) {
  const byCnpj = new Map();
  let pos = text.indexOf("\n") + 1; // pula o cabeçalho
  while (pos > 0 && pos < text.length) {
    let end = text.indexOf("\n", pos);
    if (end < 0) end = text.length;
    const line = text.slice(pos, end).replace(/\r$/, "");
    pos = end + 1;
    const c = line.split(";");
    if (c.length !== 17) continue;
    let co = byCnpj.get(c[0]);
    if (!co) {
      co = { name: c[1], refs: new Map(), rows: [] };
      byCnpj.set(c[0], co);
    }
    const ref = c[2].slice(0, 7);
    const ver = Number(c[3]) || 1;
    if ((co.refs.get(ref) || 0) < ver) co.refs.set(ref, ver);
    if (c[4] !== "Companhia" || (c[10] !== "Ações" && c[10] !== "Units")) continue;
    const buy = INSIDER_BUY.has(c[7]);
    if (!buy && !INSIDER_SELL.has(c[7])) continue;
    const qty = Number(c[14]) || 0;
    const price = Number(c[15]) || 0;
    const vol = Number(c[16]) || qty * price;
    if (!(vol > 0)) continue;
    co.rows.push({ ref, ver, cargo: c[6], buy, cls: c[11], date: c[13] || `${ref}-01`, qty, vol, key: line });
  }
  return byCnpj;
}

function insiderOldWorkerError() {
  const e = new Error("servidor de dados sem o endpoint da CVM");
  e.code = "old-worker";
  return e;
}

function loadVlmoYear(ano) {
  if (!vlmoYears.has(ano)) {
    const p = (async () => {
      const res = await fetchWithTimeout(`${dataProxyBase}/cvm-vlmo?ano=${ano}`, {}, 60000);
      if (res.status === 404) {
        const j = await res.json().catch(() => ({}));
        if (/endpoint/i.test(j?.error || "")) throw insiderOldWorkerError();
        return new Map(); // ano ainda sem arquivo (começo de janeiro)
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await unzipEntry(await res.arrayBuffer(), (n) => /_con_\d{4}\.csv$/i.test(n));
      if (!bytes) throw new Error("arquivo da CVM sem a tabela de negociações");
      return parseVlmo(new TextDecoder("windows-1252").decode(bytes));
    })();
    p.catch(() => vlmoYears.delete(ano));
    vlmoYears.set(ano, p);
  }
  return vlmoYears.get(ano);
}

// CNPJ de cada ticker (B3), guardado no aparelho: quase nunca muda
async function lookupCnpjs(tickers) {
  let cache = {};
  try {
    cache = JSON.parse(localStorage.getItem(INSIDER_CNPJ_KEY) || "{}") || {};
  } catch (e) {}
  const need = tickers.filter((t) => !cache[t] || (!cache[t].cnpj && Date.now() - cache[t].at > 86400000));
  let answered = !need.length;
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const j = await proxyFetch("/empresas", { tickers: batch.join(",") }, 60000);
    if (!j?.results) continue;
    answered = true;
    batch.forEach((t) => {
      if (t in j.results) cache[t] = { at: Date.now(), cnpj: j.results[t]?.cnpj || "", nome: j.results[t]?.nome || "" };
    });
  }
  if (!answered && !tickers.some((t) => cache[t])) throw insiderOldWorkerError();
  safeLocalSet(INSIDER_CNPJ_KEY, JSON.stringify(cache));
  return cache;
}

function buildInsiderResult(ticker, info, years) {
  if (!info?.cnpj) return { ticker, missing: "Não encontramos esta empresa na B3 (FIIs, ETFs e BDRs não entram neste formulário)." };
  const parts = years.map((m) => m.get(fmtCnpj(info.cnpj))).filter(Boolean);
  if (!parts.length) return { ticker, nome: info.nome, missing: "A empresa não enviou este formulário à CVM no período." };
  const maxVer = new Map();
  parts.forEach((p) => p.refs.forEach((v, r) => maxVer.set(r, Math.max(maxVer.get(r) || 0, v))));
  const endRef = [...maxVer.keys()].sort().pop();
  const months = [];
  let [y, m] = endRef.split("-").map(Number);
  for (let i = 0; i < 12; i++) {
    months.unshift(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (!m) {
      m = 12;
      y -= 1;
    }
  }
  const inWindow = new Set(months);
  const seen = new Set(); // o arquivo da CVM repete algumas linhas idênticas
  const rows = [];
  parts.forEach((p) =>
    p.rows.forEach((r) => {
      if (!inWindow.has(r.ref) || r.ver !== maxVer.get(r.ref) || seen.has(r.key)) return;
      seen.add(r.key);
      rows.push(r);
    })
  );
  const byMonth = new Map(months.map((k) => [k, { buy: 0, sell: 0 }]));
  const groups = new Map();
  const agg = new Map();
  let buy = 0;
  let sell = 0;
  rows.forEach((r) => {
    const side = r.buy ? "buy" : "sell";
    byMonth.get(r.ref)[side] += r.vol;
    if (r.buy) buy += r.vol;
    else sell += r.vol;
    const g = groups.get(r.cargo) || { buy: 0, sell: 0 };
    g[side] += r.vol;
    groups.set(r.cargo, g);
    // Negociações do mesmo dia, cargo, lado e classe viram uma linha só
    const k = `${r.date}|${r.cargo}|${side}|${r.cls}`;
    const a = agg.get(k) || { date: r.date, cargo: r.cargo, buy: r.buy, cls: r.cls, qty: 0, vol: 0 };
    a.qty += r.qty;
    a.vol += r.vol;
    agg.set(k, a);
  });
  return {
    ticker,
    nome: parts[0].name || info.nome,
    endRef,
    months: months.map((k) => ({ k, ...byMonth.get(k) })),
    groups,
    buy,
    sell,
    net: buy - sell,
    trades: [...agg.values()].sort((a, b) => b.date.localeCompare(a.date) || b.vol - a.vol)
  };
}

function setInsiderSource(src) {
  insiderSource = src;
  document.querySelectorAll("[data-insider-source]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-insider-source") === src));
  insiderPicker.set(src === "carteira" ? portfolioTickersOf(INSIDER_TYPES) : []);
}

function openInsidersTool(returnTo = "insights") {
  state.toolReturnView = returnTo;
  setInsiderSource("carteira");
  document.getElementById("insider-result").classList.add("hidden");
  switchActiveView("tool-insiders");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (insiderPicker.list.length) runInsiders();
}

function renderInsidersMessage(msg) {
  document.getElementById("insider-summary").innerHTML = `<p class="ins-card-sub">${escapeHtml(msg)}</p>`;
  document.getElementById("insider-list").innerHTML = "";
  document.getElementById("insider-notes").textContent = "";
  document.getElementById("insider-result").classList.remove("hidden");
}

async function runInsiders() {
  const tickers = insiderPicker.list.slice();
  if (!tickers.length) {
    showToast("Escolha pelo menos uma empresa.");
    return;
  }
  if (!hasDataProxy()) {
    renderInsidersMessage("Esta ferramenta precisa do servidor de dados (Cloudflare Worker) configurado.");
    return;
  }
  const btn = document.getElementById("btn-run-insiders");
  btn.disabled = true;
  btn.textContent = "Buscando dados da CVM…";
  try {
    const cnpjs = await lookupCnpjs(tickers);
    const ano = new Date().getFullYear();
    const years = await Promise.all([loadVlmoYear(ano), loadVlmoYear(ano - 1)]);
    if (!years[0].size) years.push(await loadVlmoYear(ano - 2)); // começo do ano: arquivo novo ainda vazio
    renderInsidersResult(tickers.map((t) => buildInsiderResult(t, cnpjs[t], years)));
  } catch (e) {
    console.warn("Negociações da CVM indisponíveis:", e?.message || e);
    renderInsidersMessage(
      e?.code === "old-worker"
        ? "Para ver as negociações, publique a versão nova do servidor de dados (worker) que acompanha esta atualização."
        : "Não foi possível baixar os dados da CVM agora. Tente de novo em alguns minutos."
    );
  } finally {
    btn.disabled = false;
    btn.textContent = "Ver as negociações";
  }
}

function insiderCardHTML(r) {
  const head = `
    <button type="button" class="dir-head" data-insider-ticker="${escapeHtml(r.ticker)}">
      <span class="dir-name"><span class="dir-ticker">${escapeHtml(r.ticker)}</span><span class="ins-card-sub">${escapeHtml(r.nome || "")}</span></span>
      ${r.missing ? "" : `<span class="dir-verdict ${r.net > 0 ? "up" : r.net < 0 ? "down" : "flat"}">${r.buy + r.sell === 0 ? "Sem negociações" : r.net > 0 ? "Mais compras" : r.net < 0 ? "Mais vendas" : "Equilibrado"}</span>`}
    </button>`;
  if (r.missing) return `<div class="ins-card dir-card">${head}<p class="ins-card-sub">${escapeHtml(r.missing)}</p></div>`;

  const totals = `
    <div class="dir-totals">
      <div><span class="dir-tot-label">Compraram</span><span class="dir-tot-val var-up">${insMoney(r.buy)}</span></div>
      <div><span class="dir-tot-label">Venderam</span><span class="dir-tot-val var-down">${insMoney(r.sell)}</span></div>
      <div><span class="dir-tot-label">Saldo</span><span class="dir-tot-val ${r.net > 0 ? "var-up" : r.net < 0 ? "var-down" : ""}">${r.net > 0 ? "+" : r.net < 0 ? "−" : ""}${insMoney(Math.abs(r.net))}</span></div>
    </div>`;
  if (!r.trades.length) {
    return `<div class="ins-card dir-card">${head}${totals}<p class="ins-card-sub">Nenhuma compra ou venda de ações informada entre ${insMonthLabel(r.months[0].k)} e ${insMonthLabel(r.endRef)}.</p></div>`;
  }

  const maxM = Math.max(1, ...r.months.map((m) => Math.max(m.buy, m.sell)));
  const h = (v) => (v > 0 ? Math.max(4, Math.round((v / maxM) * 100)) : 0);
  const monthsHTML = r.months
    .map(
      (m) => `
      <div class="dir-mcol" title="${insMonthLabel(m.k)}: compras ${insMoney(m.buy)} · vendas ${insMoney(m.sell)}">
        <div class="dir-mtop"><i class="dir-mbuy" style="height:${h(m.buy)}%"></i></div>
        <div class="dir-mbot"><i class="dir-msell" style="height:${h(m.sell)}%"></i></div>
        <span class="dir-mlabel">${MONTHS_SHORT[Number(m.k.slice(5, 7)) - 1]}</span>
      </div>`
    )
    .join("");

  const maxG = Math.max(1, ...[...r.groups.values()].map((g) => Math.max(g.buy, g.sell)));
  const w = (v) => (v > 0 ? Math.max(3, Math.round((v / maxG) * 100)) : 0);
  const groupsHTML = INSIDER_GROUPS.filter((g) => r.groups.has(g.key))
    .map((g) => {
      const v = r.groups.get(g.key);
      return `
      <div class="dir-group">
        <span class="dir-glabel">${g.label}</span>
        <div class="dir-gbar"><i class="buy" style="width:${w(v.buy)}%"></i><em>${v.buy ? insMoney(v.buy) : "—"}</em></div>
        <div class="dir-gbar"><i class="sell" style="width:${w(v.sell)}%"></i><em>${v.sell ? insMoney(v.sell) : "—"}</em></div>
      </div>`;
    })
    .join("");

  const tradesHTML = r.trades
    .slice(0, INSIDER_MAX_TRADES)
    .map((t) => {
      const [yy, mm, dd] = t.date.split("-");
      const avg = t.qty > 0 ? t.vol / t.qty : 0;
      return `
      <div class="dir-trade">
        <span class="dir-tdate">${dd}/${mm}/${yy.slice(2)}</span>
        <span class="dir-tmain">
          <span class="dir-tline"><span class="${t.buy ? "var-up" : "var-down"}">${t.buy ? "Compra" : "Venda"}</span> · ${escapeHtml(insiderCargoLabel(t.cargo))}</span>
          <small>${fmtShares(t.qty)} ${escapeHtml(t.cls || "")}${avg > 0 ? ` a R$ ${mktNum(avg, 2)}` : ""}</small>
        </span>
        <span class="dir-tvol">${insMoney(t.vol)}</span>
      </div>`;
    })
    .join("");

  return `
    <div class="ins-card dir-card">
      ${head}
      ${totals}
      <div class="dir-section-label">Mês a mês <span>(compras acima, vendas abaixo)</span></div>
      <div class="dir-months">${monthsHTML}</div>
      <div class="dir-section-label">Quem negociou</div>
      <div class="dir-groups">
        <div class="dir-group dir-group-head"><span></span><span>Compras</span><span>Vendas</span></div>
        ${groupsHTML}
      </div>
      <details class="tool-details dir-trades">
        <summary>Ver as negociações (${r.trades.length})</summary>
        <div class="dir-trade-list">${tradesHTML}</div>
        ${r.trades.length > INSIDER_MAX_TRADES ? `<p class="ins-card-sub">Mostrando as ${INSIDER_MAX_TRADES} mais recentes.</p>` : ""}
      </details>
      <p class="ins-card-sub dir-period">De ${insMonthLabel(r.months[0].k)} a ${insMonthLabel(r.endRef)} (último mês enviado à CVM)</p>
    </div>`;
}

function renderInsidersResult(results) {
  const ok = results.filter((r) => !r.missing);
  const buyers = ok.filter((r) => r.net > 0);
  const sellers = ok.filter((r) => r.net < 0);
  const quiet = ok.filter((r) => r.buy + r.sell === 0);
  const names = (list) => list.map((r) => escapeHtml(r.ticker)).join(", ");
  document.getElementById("insider-summary").innerHTML = `
    <div class="ins-card-title">Resumo de 12 meses</div>
    <div class="ins-card-sub" style="margin-bottom: 12px;">${ok.length} ${ok.length === 1 ? "empresa analisada" : "empresas analisadas"}</div>
    <div class="dir-summary">
      <div class="dir-sum-item up"><span class="dir-sum-num">${buyers.length}</span><span class="dir-sum-label">com mais compras</span><span class="dir-sum-list">${names(buyers) || "—"}</span></div>
      <div class="dir-sum-item down"><span class="dir-sum-num">${sellers.length}</span><span class="dir-sum-label">com mais vendas</span><span class="dir-sum-list">${names(sellers) || "—"}</span></div>
      <div class="dir-sum-item"><span class="dir-sum-num">${quiet.length}</span><span class="dir-sum-label">sem negociações</span><span class="dir-sum-list">${names(quiet) || "—"}</span></div>
    </div>`;
  // Primeiro quem mais movimentou
  const order = results.slice().sort((a, b) => (b.missing ? -1 : b.buy + b.sell) - (a.missing ? -1 : a.buy + a.sell));
  document.getElementById("insider-list").innerHTML = order.map(insiderCardHTML).join("");
  document.getElementById("insider-notes").textContent =
    "Fonte: CVM, Dados Abertos — formulário de valores mobiliários negociados e detidos (art. 11 da Resolução CVM 44), versão mais recente de cada mês. As empresas enviam até o dia 10 do mês seguinte, por isso os dados chegam com 1 a 2 meses de atraso. Contam só compras e vendas de ações e units da própria empresa; planos de remuneração, empréstimos de ações, doações e heranças ficam de fora. \"Vinculado\" inclui cônjuges, dependentes e empresas ligadas a essas pessoas. Venda de diretor também pode ser planejamento pessoal: use como informação, não como recomendação.";
  document.getElementById("insider-result").classList.remove("hidden");
}

function initInsidersTool() {
  insiderPicker = createTickerPicker({
    input: "insider-ticker-input",
    suggest: "insider-suggestions",
    chips: "insider-chips",
    max: 10,
    filter: (type) => INSIDER_TYPES.includes(type),
    emptyText: () => (insiderSource === "carteira" ? "Sua carteira não tem ações. Escolha as empresas." : "Nenhuma empresa escolhida.")
  });
  document.querySelectorAll("[data-insider-source]").forEach((b) => b.addEventListener("click", () => setInsiderSource(b.getAttribute("data-insider-source"))));
  document.getElementById("btn-run-insiders")?.addEventListener("click", runInsiders);
  document.getElementById("insider-list")?.addEventListener("click", (e) => {
    const head = e.target.closest("[data-insider-ticker]");
    if (head) openAssetDetailView(head.getAttribute("data-insider-ticker"), "tool-insiders");
  });
  document.getElementById("btn-back-from-insiders")?.addEventListener("click", () => {
    const v = state.toolReturnView || "insights";
    if (v === "insights") renderInsightsHub();
    switchActiveView(v);
  });
}

/* =====================================================================
   LIVROS E CONHECIMENTO
   Livros: biblioteca pessoal de PDFs guardada no próprio aparelho (IndexedDB), separada por conta.
   Conhecimento: fichas técnicas de consulta, com calculadora e dados ao vivo quando existem.
   ===================================================================== */
const LIB_DB_NAME = "investe_library";
const BOOK_THEMES = ["Valuation", "Economia e juros", "Renda fixa", "Dividendos", "Carteira e risco", "Outros"];
const NOTE_THEMES = ["Juros e macro", "Renda fixa", "Valuation", "Dividendos", "FIIs", "Câmbio", "Impostos"];
const BOOK_COVERS = [
  { bg: "#23262f", fg: "#ffffff", accent: "#c49a45" },
  { bg: "#c49a45", fg: "#181a20", accent: "#181a20" },
  { bg: "#181a20", fg: "#ffffff", accent: "#9ca3af" },
  { bg: "#eef1f5", fg: "#111827", accent: "#a16207" },
  { bg: "#2f333d", fg: "#ffffff", accent: "#c49a45" },
  { bg: "#ffffff", fg: "#111827", accent: "#23262f" }
];
const libState = { tab: "livros", bookTheme: "Todos", noteTheme: "Todos", books: [], currentBookId: null, editingId: null, currentNoteId: null, live: null };

/* ---------- Banco local (IndexedDB) ---------- */
let libDbPromise = null;
function openLibDb() {
  if (!libDbPromise) {
    libDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("Este navegador não guarda arquivos"));
      const req = indexedDB.open(LIB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("books")) db.createObjectStore("books", { keyPath: "id" }).createIndex("uid", "uid");
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    libDbPromise.catch(() => (libDbPromise = null));
  }
  return libDbPromise;
}

function libTx(stores, mode, fn) {
  return openLibDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        let result;
        Promise.resolve(fn(tx)).then((r) => (result = r));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Operação cancelada"));
      })
  );
}

const idbReq = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const libUid = () => state.user?.uid || "guest";

async function loadBooks() {
  try {
    const list = await libTx(["books"], "readonly", (tx) => idbReq(tx.objectStore("books").index("uid").getAll(libUid())));
    libState.books = (list || []).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  } catch (e) {
    console.warn("Biblioteca indisponível:", e?.message || e);
    libState.books = [];
  }
  return libState.books;
}

const saveBookMeta = (book) => libTx(["books"], "readwrite", (tx) => tx.objectStore("books").put(book));
const getBookFile = (id) => libTx(["files"], "readonly", (tx) => idbReq(tx.objectStore("files").get(id))).then((r) => r?.blob || null);

function countPdfPages(buf) {
  try {
    const text = new TextDecoder("latin1").decode(buf);
    const n = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
    if (n) return n;
    const counts = [...text.matchAll(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
    return counts.length ? Math.max(...counts) : 0;
  } catch (e) {
    return 0;
  }
}

function titleFromFileName(name) {
  return String(name || "Livro")
    .replace(/\.pdf$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

async function addBookFiles(fileList) {
  const files = [...fileList].filter((f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) {
    showToast("Escolha arquivos em PDF.");
    return;
  }
  try {
    navigator.storage?.persist?.();
  } catch (e) {}
  const btn = document.getElementById("btn-add-book");
  btn.disabled = true;
  let added = 0;
  let lastId = null;
  for (const f of files) {
    btn.textContent = `Guardando ${added + 1} de ${files.length}…`;
    try {
      const buf = await f.arrayBuffer();
      const id = `bk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const book = {
        id,
        uid: libUid(),
        title: titleFromFileName(f.name),
        author: "",
        theme: "Outros",
        summary: "",
        fileName: f.name,
        size: f.size,
        pages: countPdfPages(buf),
        addedAt: Date.now(),
        openedAt: 0
      };
      await libTx(["books", "files"], "readwrite", (tx) => {
        tx.objectStore("files").put({ id, blob: new Blob([buf], { type: "application/pdf" }) });
        tx.objectStore("books").put(book);
      });
      added++;
      lastId = id;
    } catch (e) {
      console.warn("PDF não guardado:", f.name, e?.message || e);
      showToast(/quota/i.test(String(e?.name || e)) ? "Sem espaço no aparelho para este PDF." : `Não foi possível guardar ${f.name}.`);
    }
  }
  btn.disabled = false;
  btn.innerHTML = btn.dataset.label;
  await loadBooks();
  renderLibraryBooks();
  if (added === 1) {
    showToast("PDF adicionado. Confira o título e o autor.");
    openBookEditModal(lastId);
  } else if (added > 1) {
    showToast(`${added} PDFs adicionados.`);
  }
}

/* ---------- Capas e lista ---------- */
function bookCover(book) {
  let h = 0;
  for (const ch of book.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return BOOK_COVERS[h % BOOK_COVERS.length];
}

function bookCoverHTML(book, big = false) {
  const c = bookCover(book);
  return `
    <div class="lib-cover ${big ? "lib-cover-big" : ""}" style="background:${c.bg};color:${c.fg}" aria-hidden="true">
      <span class="lib-cover-tag" style="color:${c.accent}">${escapeHtml(book.theme || "")}</span>
      <span class="lib-cover-title">${escapeHtml(book.title)}</span>
      <i class="lib-cover-bar" style="background:${c.accent}"></i>
    </div>`;
}

const fmtFileSize = (b) => (b >= 1048576 ? `${mktNum(b / 1048576, 1)} MB` : `${mktNum(Math.max(1, b / 1024), 0)} KB`);
const normSearch = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function renderPills(containerId, options, active, attr) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = ["Todos", ...options]
    .map((o) => `<button type="button" class="tab-pill ${o === active ? "active" : ""}" ${attr}="${escapeHtml(o)}">${escapeHtml(o)}</button>`)
    .join("");
}

function renderLibraryBooks() {
  const q = normSearch(document.getElementById("lib-book-search")?.value);
  const used = BOOK_THEMES.filter((t) => libState.books.some((b) => b.theme === t));
  if (libState.bookTheme !== "Todos" && !used.includes(libState.bookTheme)) libState.bookTheme = "Todos";
  renderPills("lib-book-themes", used.length > 1 ? used : [], libState.bookTheme, "data-book-theme");
  const list = libState.books.filter(
    (b) => (libState.bookTheme === "Todos" || b.theme === libState.bookTheme) && (!q || normSearch(`${b.title} ${b.author}`).includes(q))
  );
  const total = libState.books.length;
  document.getElementById("library-sub").textContent =
    libState.tab === "livros" ? (total ? `${total} ${total === 1 ? "livro" : "livros"} em PDF` : "Sua biblioteca de PDFs") : `${KNOWLEDGE_NOTES.length} fichas técnicas para consulta`;

  const last = !q && libState.bookTheme === "Todos" ? libState.books.filter((b) => b.openedAt).sort((a, b) => b.openedAt - a.openedAt)[0] : null;
  document.getElementById("lib-last-opened").innerHTML = last
    ? `<button type="button" class="lib-last-card" data-book-open="${escapeHtml(last.id)}">
        ${bookCoverHTML(last)}
        <span class="lib-last-text">
          <span class="lib-last-label">Aberto por último</span>
          <span class="lib-last-title">${escapeHtml(last.title)}</span>
          <span class="lib-last-meta">${escapeHtml(last.author || "Autor não informado")}</span>
        </span>
      </button>`
    : "";

  const grid = document.getElementById("lib-book-grid");
  if (!total) {
    grid.innerHTML = `
      <div class="card lib-empty">
        <span class="lib-shortcut-books" aria-hidden="true"><i></i><i></i><i></i></span>
        <div class="ins-card-title">Sua biblioteca está vazia</div>
        <p class="ins-card-sub">Adicione os PDFs dos seus livros para ler no app ou baixar quando quiser.</p>
      </div>`;
    return;
  }
  grid.innerHTML = list.length
    ? list
        .map(
          (b) => `
      <button type="button" class="lib-book" data-book-open="${escapeHtml(b.id)}">
        ${bookCoverHTML(b)}
        <span class="lib-book-title">${escapeHtml(b.title)}</span>
        <span class="lib-book-meta">PDF${b.pages ? ` · ${b.pages} págs` : ` · ${fmtFileSize(b.size)}`}</span>
      </button>`
        )
        .join("")
    : `<p class="ins-card-sub lib-none">Nenhum livro encontrado.</p>`;
}

/* ---------- Detalhe do livro ---------- */
function openBookDetail(id) {
  const b = libState.books.find((x) => x.id === id);
  if (!b) return;
  libState.currentBookId = id;
  document.getElementById("book-detail-body").innerHTML = `
    <div class="lib-detail-cover">${bookCoverHTML(b, true)}</div>
    <div class="lib-detail-head">
      <h2>${escapeHtml(b.title)}</h2>
      <p>${escapeHtml(b.author || "Autor não informado")}</p>
    </div>
    <div class="lib-detail-stats">
      <div><span>Páginas</span><b>${b.pages || "—"}</b></div>
      <div><span>Arquivo</span><b>PDF · ${fmtFileSize(b.size)}</b></div>
      <div><span>Tema</span><b>${escapeHtml(b.theme || "Outros")}</b></div>
    </div>
    <div class="card lib-detail-about">
      <h3>Sobre o livro</h3>
      <p>${b.summary ? escapeHtml(b.summary) : `<span class="ins-card-sub">Sem descrição. Toque em Editar para escrever uma.</span>`}</p>
      <p class="ins-card-sub">Adicionado em ${new Date(b.addedAt).toLocaleDateString("pt-BR")} · ${escapeHtml(b.fileName || "")}</p>
    </div>`;
  switchActiveView("book-detail");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function useBookFile(mode) {
  const b = libState.books.find((x) => x.id === libState.currentBookId);
  if (!b) return;
  const blob = await getBookFile(b.id).catch(() => null);
  if (!blob) {
    showToast("Arquivo não encontrado neste aparelho.");
    return;
  }
  const url = URL.createObjectURL(blob);
  if (mode === "read") {
    const w = window.open(url, "_blank");
    if (!w) location.href = url;
  } else {
    const a = document.createElement("a");
    a.href = url;
    a.download = b.fileName || `${b.title}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  b.openedAt = Date.now();
  saveBookMeta(b).catch(() => {});
}

function openBookEditModal(id) {
  const b = libState.books.find((x) => x.id === id);
  if (!b) return;
  libState.editingId = id;
  document.getElementById("book-edit-name").value = b.title || "";
  document.getElementById("book-edit-author").value = b.author || "";
  document.getElementById("book-edit-theme").innerHTML = BOOK_THEMES.map((t) => `<option ${t === b.theme ? "selected" : ""}>${t}</option>`).join("");
  document.getElementById("book-edit-summary").value = b.summary || "";
  document.getElementById("book-edit-modal").classList.remove("hidden");
}

const closeBookEditModal = () => document.getElementById("book-edit-modal").classList.add("hidden");

async function saveBookEdit() {
  const b = libState.books.find((x) => x.id === libState.editingId);
  if (!b) return closeBookEditModal();
  const title = document.getElementById("book-edit-name").value.trim();
  if (!title) {
    showToast("Informe o título.");
    return;
  }
  b.title = title;
  b.author = document.getElementById("book-edit-author").value.trim();
  b.theme = document.getElementById("book-edit-theme").value;
  b.summary = document.getElementById("book-edit-summary").value.trim();
  await saveBookMeta(b).catch(() => showToast("Não foi possível salvar."));
  closeBookEditModal();
  renderLibraryBooks();
  if (document.getElementById("view-book-detail").classList.contains("active")) openBookDetail(b.id);
}

async function deleteBook() {
  const b = libState.books.find((x) => x.id === libState.editingId);
  if (!b) return;
  if (!confirm(`Remover "${b.title}" deste aparelho? O arquivo PDF será apagado daqui.`)) return;
  await libTx(["books", "files"], "readwrite", (tx) => {
    tx.objectStore("books").delete(b.id);
    tx.objectStore("files").delete(b.id);
  }).catch(() => {});
  closeBookEditModal();
  await loadBooks();
  renderLibraryBooks();
  if (document.getElementById("view-book-detail").classList.contains("active")) switchActiveView("library");
  showToast("Livro removido.");
}

/* ---------- Fichas técnicas ---------- */
const kNum = (v) => {
  const n = parseFloat(String(v ?? "").replace(/\./g, (m, i, s) => (s.includes(",") ? "" : m)).replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const kPct = (v, d = 2) => (Number.isFinite(v) ? `${mktNum(v, d)}%` : "—");
const kX = (v, d = 1) => (Number.isFinite(v) ? mktNum(v, d) : "—");
const kBRL = (v) => (Number.isFinite(v) ? `R$ ${mktNum(v, 2)}` : "—");

const KNOWLEDGE_NOTES = [
  {
    id: "pl",
    theme: "Valuation",
    title: "P/L além do preço sobre lucro",
    summary: "Lucro recorrente, PEG, P/L de ciclo e a ligação com P/VP e ROE.",
    lead: "O múltiplo mais citado do mercado e um dos mais fáceis de ler errado. O que decide a leitura é qual lucro está no denominador.",
    formulas: [
      ["P/L = Valor de mercado ÷ Lucro líquido 12m", "Lucro atribuível aos controladores, soma dos últimos 4 trimestres"],
      ["L/P = 1 ÷ P/L", "Earnings yield: o lucro como taxa sobre o preço, comparável a juros"],
      ["PEG = P/L ÷ crescimento do lucro (% a.a.)", "Ajusta o múltiplo pelo crescimento esperado; perto de 1 é a referência clássica"],
      ["P/VP = P/L × ROE", "Identidade: liga o múltiplo de lucro ao de patrimônio"]
    ],
    blocks: [
      {
        title: "Lucro contábil × lucro recorrente",
        text: "O lucro do balanço inclui efeitos que não se repetem. O P/L ajustado tira estes itens do denominador:",
        items: [
          "Ganho ou perda na venda de ativos e participações",
          "Impairment (baixa contábil de ativos)",
          "Créditos tributários e decisões judiciais pontuais",
          "Variação cambial sobre dívida em moeda estrangeira",
          "Efeito de mudança de alíquota em impostos diferidos"
        ]
      }
    ],
    traps: [
      ["Empresas cíclicas", "No pico do ciclo (commodities, siderurgia) o lucro está alto e o P/L parece baixo justamente quando o risco de queda é maior. Use o lucro médio de um ciclo inteiro."],
      ["Bancos e seguradoras", "O lucro depende de provisões e alavancagem. P/VP lido junto com o ROE costuma dizer mais que o P/L isolado."],
      ["Holdings", "O lucro vem da equivalência patrimonial das controladas. Compare também o desconto sobre o valor de mercado das participações."],
      ["Crescimento alto", "P/L alto pode ser barato se o lucro cresce rápido e com retorno alto sobre o capital. O PEG coloca os dois na mesma conta."],
      ["Prejuízo ou lucro perto de zero", "O P/L fica negativo ou explode. Nesses casos EV/EBITDA ou EV/Receita são mais úteis."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["price", "Preço (R$)", "30"],
        ["lpa", "LPA 12m (R$)", "3"],
        ["g", "Crescimento (% a.a.)", "8"]
      ],
      compute: ({ price, lpa, g }) => {
        const pl = price > 0 && lpa ? price / lpa : NaN;
        return [
          ["P/L", kX(pl)],
          ["L/P", kPct(price > 0 ? (lpa / price) * 100 : NaN, 1)],
          ["PEG", pl > 0 && g > 0 ? kX(pl / g, 2) : "—"]
        ];
      }
    },
    live: "pl",
    related: ["ebitda", "roic-wacc", "premio-risco", "dy-payout"],
    refs: ["Aswath Damodaran — Avaliação de Investimentos", "Benjamin Graham e David Dodd — Security Analysis", "Koller, Goedhart e Wessels — Valuation (McKinsey)"],
    sources: "Demonstrações financeiras (CVM), cotações (B3)."
  },
  {
    id: "inflacao-implicita",
    theme: "Juros e macro",
    title: "Inflação implícita",
    summary: "O que o Prefixado contra o IPCA+ revela sobre a inflação esperada.",
    lead: "A diferença entre a taxa de um título prefixado e a de um IPCA+ de prazo parecido é a inflação que deixa os dois empatados. É a forma mais direta de ler a expectativa de inflação embutida nos preços do mercado.",
    formulas: [
      ["Implícita = (1 + Prefixado) ÷ (1 + Juro real) − 1", "Equação de Fisher; use taxas anuais e vencimentos próximos"],
      ["Implícita ≈ Prefixado − Juro real", "Aproximação que superestima um pouco quando os juros são altos"]
    ],
    blocks: [
      {
        title: "Como usar",
        items: [
          "Se você acha que o IPCA médio até o vencimento ficará acima da implícita, o IPCA+ tende a render mais que o Prefixado.",
          "Se acha que ficará abaixo, o Prefixado tende a ganhar.",
          "Compare a implícita com a projeção do Boletim Focus (Banco Central) para os mesmos anos."
        ]
      },
      {
        title: "Por que não é só expectativa",
        text: "A implícita embute também um prêmio de risco inflacionário: quem compra o Prefixado exige ser pago pela incerteza da inflação. Por isso ela costuma ficar acima da expectativa pura, principalmente nos prazos longos."
      }
    ],
    traps: [
      ["Vencimentos diferentes", "O Tesouro Direto raramente tem Prefixado e IPCA+ com a mesma data. Diferença de meses distorce pouco; de anos, distorce bastante."],
      ["Juros semestrais", "Títulos com cupom têm duration menor que os sem cupom do mesmo vencimento. Compare sem cupom com sem cupom."],
      ["Defasagem do IPCA", "O VNA do IPCA+ usa o IPCA com defasagem de cerca de um mês e projeção no mês corrente."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["pre", "Prefixado (% a.a.)", "13,6"],
        ["real", "IPCA+ (% a.a.)", "7,2"]
      ],
      compute: ({ pre, real }) => [
        ["Implícita", kPct(((1 + pre / 100) / (1 + real / 100) - 1) * 100)],
        ["Aproximação", kPct(pre - real)]
      ]
    },
    live: "breakeven",
    related: ["duration", "premio-risco", "paridade-juros"],
    refs: ["Frederic Mishkin — Moeda, Bancos e Mercados Financeiros", "Olivier Blanchard — Macroeconomia"],
    sources: "Preços e taxas do Tesouro Direto (Tesouro Transparente)."
  },
  {
    id: "duration",
    theme: "Renda fixa",
    title: "Duration e marcação a mercado",
    summary: "Quanto um título oscila quando a curva de juros anda 1 ponto.",
    lead: "Título de renda fixa tem preço todo dia. Se os juros sobem, o preço cai; se caem, sobe. A duration mede essa sensibilidade e explica por que um IPCA+ longo pode oscilar como ação.",
    formulas: [
      ["Duration de Macaulay = Σ (t × VP do fluxo t) ÷ Preço", "Prazo médio dos fluxos, ponderado pelo valor presente; num título sem cupom é o próprio prazo"],
      ["Duration modificada = Macaulay ÷ (1 + taxa)", "Variação % do preço para cada 1 ponto de taxa"],
      ["ΔPreço % ≈ − Duration modificada × ΔTaxa", "Aproximação linear; a convexidade torna a queda menor e a alta maior que a reta"]
    ],
    blocks: [
      {
        title: "Na prática",
        items: [
          "Prefixado de 5 anos a 13%: duration modificada ≈ 4,4. Alta de 1 ponto nos juros ≈ queda de 4,4% no preço.",
          "IPCA+ de 20 anos a 7%: duration modificada ≈ 18,7. Alta de 1 ponto no juro real ≈ queda perto de 17% no preço (já com a convexidade).",
          "Levado até o vencimento, o título paga a taxa contratada: a marcação a mercado só vira perda ou ganho se você vender antes.",
          "Versões com juros semestrais devolvem caixa antes e têm duration menor que as sem cupom do mesmo vencimento."
        ]
      }
    ],
    traps: [
      ["Tesouro Selic", "Tem duration quase zero porque acompanha a Selic diária; oscila apenas com o ágio ou deságio, que é pequeno."],
      ["Recompra do Tesouro", "O Tesouro Direto recompra pelo preço de mercado com spread entre taxa de compra e venda; a rentabilidade bruta de curto prazo pode ficar negativa."],
      ["CDB prefixado", "Também tem duration, mas sem liquidez diária o preço não aparece. Vender antes no mercado secundário mostra a marcação."]
    ],
    calc: {
      title: "Calcule (título sem cupom)",
      inputs: [
        ["anos", "Prazo (anos)", "5"],
        ["taxa", "Taxa atual (% a.a.)", "13"],
        ["choque", "Variação da taxa (p.p.)", "1"]
      ],
      compute: ({ anos, taxa, choque }) => {
        const y = taxa / 100;
        const dmod = anos / (1 + y);
        const exato = (Math.pow((1 + y) / (1 + y + choque / 100), anos) - 1) * 100;
        return [
          ["Duration mod.", kX(dmod, 2)],
          ["Aprox. linear", kPct(-dmod * choque)],
          ["Variação exata", kPct(exato)]
        ];
      }
    },
    related: ["inflacao-implicita", "premio-risco"],
    refs: ["Frank Fabozzi — Bond Markets, Analysis, and Strategies", "John C. Hull — Opções, Futuros e Outros Derivativos"],
    sources: "Metodologia de cálculo do Tesouro Direto e B3."
  },
  {
    id: "ebitda",
    theme: "Valuation",
    title: "EBITDA ajustado e IFRS 16",
    summary: "O que entra no ajuste, por que EBITDA não é caixa e o EV/EBITDA.",
    lead: "EBITDA (LAJIDA) mede o resultado da operação antes de juros, impostos, depreciação e amortização. É útil para comparar operações com estruturas de capital diferentes, desde que se saiba o que ele deixa de fora.",
    formulas: [
      ["EBITDA = EBIT + Depreciação + Amortização", "EBIT = lucro operacional antes do resultado financeiro e dos impostos"],
      ["EV = Valor de mercado + Dívida líquida + Minoritários", "Valor da empresa para todos os financiadores"],
      ["EV/EBITDA", "Múltiplo que não depende de quanto a empresa usa dívida"],
      ["Dívida líquida ÷ EBITDA", "Anos de geração operacional para quitar a dívida; covenants costumam ficar entre 2,5x e 3,5x"]
    ],
    blocks: [
      {
        title: "IFRS 16 (desde 2019)",
        text: "Contratos de aluguel deixaram de ser despesa operacional: viram depreciação do direito de uso e juros do passivo de arrendamento. Resultado: o EBITDA sobe, principalmente em varejo, aéreas, hospitais e locação. Para comparar com anos anteriores ou com empresas que reportam 'pré-IFRS 16', some o passivo de arrendamento à dívida ou use o EBITDA ex-IFRS 16."
      },
      {
        title: "O que costuma entrar no 'ajustado'",
        items: ["Impairment e baixas de ativos", "Ganhos ou perdas na venda de ativos", "Custos de reestruturação e de aquisição", "Remuneração em ações (alguns retiram, outros não)", "Efeitos de equivalência patrimonial"]
      }
    ],
    traps: [
      ["EBITDA não é caixa", "Ignora capex, variação do capital de giro, juros e impostos. Empresas intensivas em capital (telecom, siderurgia) podem ter EBITDA alto e pouco caixa livre."],
      ["Ajustes generosos", "Itens 'não recorrentes' que aparecem todo ano são recorrentes. Confira a conciliação que a empresa publica com o lucro."],
      ["Bancos e seguradoras", "Juros são a receita do negócio; EBITDA não se aplica. Use P/L, P/VP e ROE."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["mcap", "Valor de mercado (R$ mi)", "10000"],
        ["divida", "Dívida líquida (R$ mi)", "3000"],
        ["ebitda", "EBITDA 12m (R$ mi)", "2000"]
      ],
      compute: ({ mcap, divida, ebitda }) => {
        const ev = mcap + divida;
        return [
          ["EV", `R$ ${mktNum(ev, 0)} mi`],
          ["EV/EBITDA", ebitda > 0 ? kX(ev / ebitda) : "—"],
          ["Dív. líq./EBITDA", ebitda > 0 ? `${kX(divida / ebitda)}x` : "—"]
        ];
      }
    },
    related: ["pl", "roic-wacc"],
    refs: ["Aswath Damodaran — Avaliação de Investimentos", "Eliseu Martins, Josedilton Diniz e Gilberto Miranda — Análise Didática das Demonstrações Contábeis"],
    sources: "Demonstrações financeiras e releases de resultado (CVM)."
  },
  {
    id: "roic-wacc",
    theme: "Valuation",
    title: "ROIC contra WACC",
    summary: "Quando o crescimento cria valor e quando destrói.",
    lead: "Uma empresa só cria valor quando o retorno sobre o capital que ela investe (ROIC) é maior que o custo desse capital (WACC). Crescer com ROIC abaixo do WACC aumenta o lucro e destrói valor ao mesmo tempo.",
    formulas: [
      ["ROIC = NOPAT ÷ Capital investido", "NOPAT = EBIT × (1 − alíquota); no Brasil a alíquota nominal de IR + CSLL é 34%"],
      ["Capital investido = Patrimônio líquido + Dívida líquida", "Visão do financiamento; pela visão operacional, capital de giro + imobilizado + intangível"],
      ["WACC = E/(D+E) × Ke + D/(D+E) × Kd × (1 − t)", "Média do custo do capital próprio e da dívida após impostos"],
      ["Ke = Taxa livre de risco + β × Prêmio de mercado", "CAPM; no Brasil é comum partir do juro do Tesouro"],
      ["Valor criado (EVA) = (ROIC − WACC) × Capital investido", "Lucro econômico do ano"]
    ],
    blocks: [
      {
        title: "Leitura",
        items: [
          "ROIC acima do WACC por muitos anos indica vantagem competitiva (marca, escala, custo, rede).",
          "Com ROIC igual ao WACC, crescer não muda o valor da empresa.",
          "ROE alto pode vir só de alavancagem; o ROIC tira esse efeito ao olhar todo o capital."
        ]
      }
    ],
    traps: [
      ["Ágio de aquisições", "Incluir ou não o goodwill no capital investido muda muito o ROIC de quem cresce comprando empresas."],
      ["WACC é estimativa", "Beta e prêmio de mercado variam conforme a fonte. Teste uma faixa de WACC em vez de um número só."],
      ["Ano isolado", "Use média de vários anos, principalmente em setores cíclicos."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["ebit", "EBIT 12m (R$ mi)", "1500"],
        ["capital", "Capital investido (R$ mi)", "8000"],
        ["aliq", "Alíquota (%)", "34"],
        ["wacc", "WACC (% a.a.)", "13"]
      ],
      compute: ({ ebit, capital, aliq, wacc }) => {
        const roic = capital > 0 ? ((ebit * (1 - aliq / 100)) / capital) * 100 : NaN;
        const eva = ((roic - wacc) / 100) * capital;
        return [
          ["ROIC", kPct(roic, 1)],
          ["ROIC − WACC", Number.isFinite(roic) ? `${mktNum(roic - wacc, 1)} p.p.` : "—"],
          ["Valor criado", Number.isFinite(eva) ? `R$ ${mktNum(eva, 0)} mi` : "—"]
        ];
      }
    },
    related: ["pl", "ebitda", "premio-risco"],
    refs: ["Koller, Goedhart e Wessels — Valuation (McKinsey)", "Alexandre Assaf Neto — Finanças Corporativas e Valor", "Aswath Damodaran — Narrativa e Números"],
    sources: "Demonstrações financeiras (CVM)."
  },
  {
    id: "dy-payout",
    theme: "Dividendos",
    title: "DY sustentável e payout",
    summary: "Lucro contra caixa, crescimento possível e o DY comparado ao juro real.",
    lead: "Dividend yield alto atrai, mas o que importa é se ele se repete. Payout, geração de caixa e retorno sobre o patrimônio dizem quanto a empresa consegue pagar sem deixar de crescer.",
    formulas: [
      ["DY = Proventos 12m por ação ÷ Preço", "Dividendos + JCP brutos pagos nos últimos 12 meses"],
      ["Payout = Proventos ÷ Lucro líquido", "Parte do lucro distribuída"],
      ["DY = Payout ÷ P/L", "Liga o DY ao preço e à política de distribuição"],
      ["Crescimento sustentável g = ROE × (1 − Payout)", "Quanto o lucro pode crescer só com o que fica retido"]
    ],
    blocks: [
      {
        title: "O que olhar",
        items: [
          "Fluxo de caixa livre cobre os proventos? Dividendo pago com dívida não se sustenta.",
          "Payout acima de 100% por mais de um ano consome o patrimônio.",
          "A Lei das S.A. exige um dividendo mínimo definido no estatuto; 25% do lucro ajustado é o mais comum.",
          "Como o lucro tende a acompanhar a inflação ao longo do tempo, compare o DY com o juro real do Tesouro IPCA+, não com a Selic."
        ]
      }
    ],
    traps: [
      ["Dividendo extraordinário", "Venda de ativo ou lucro pontual infla o DY de 12 meses. Veja o histórico de 5 anos."],
      ["DY alto por queda do preço", "Se o preço caiu por piora do negócio, o dividendo futuro tende a cair também."],
      ["Estatais", "A distribuição depende também de decisões do controlador público e pode mudar de um ano para outro."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["prov", "Proventos 12m (R$/ação)", "1,2"],
        ["price", "Preço (R$)", "20"],
        ["lpa", "LPA 12m (R$)", "2"],
        ["roe", "ROE (%)", "18"]
      ],
      compute: ({ prov, price, lpa, roe }) => {
        const payout = lpa > 0 ? prov / lpa : NaN;
        return [
          ["DY", kPct(price > 0 ? (prov / price) * 100 : NaN)],
          ["Payout", kPct(payout * 100, 0)],
          ["g sustentável", Number.isFinite(payout) && roe ? kPct(roe * (1 - payout), 1) : "—"]
        ];
      }
    },
    live: "dy",
    related: ["dividendos-jcp", "pl", "premio-risco"],
    refs: ["Décio Bazin — Faça Fortuna com Ações, Antes que Seja Tarde", "Luiz Barsi Filho — O Rei dos Dividendos", "Aswath Damodaran — Avaliação de Investimentos"],
    sources: "Proventos (B3), demonstrações financeiras (CVM)."
  },
  {
    id: "premio-risco",
    theme: "Juros e macro",
    title: "Prêmio de risco da bolsa",
    summary: "L/P da bolsa menos o juro real: quanto a bolsa paga acima do Tesouro.",
    lead: "O inverso do P/L (L/P) funciona como uma taxa de retorno real aproximada das ações. Comparado ao juro real do Tesouro IPCA+, mostra quanto a bolsa paga a mais pelo risco extra.",
    formulas: [
      ["Prêmio ≈ L/P do mercado − Juro real longo", "Use o L/P de um índice amplo e um IPCA+ de prazo longo"],
      ["L/P = Lucro total ÷ Valor de mercado total", "Ponderado por valor de mercado, como um índice"],
      ["CAPE = Preço ÷ média de 10 anos do lucro real", "Versão de Shiller que suaviza o ciclo"]
    ],
    blocks: [
      {
        title: "Leitura",
        items: [
          "Prêmio alto: as ações estão baratas em relação à renda fixa, ou o mercado vê mais risco à frente.",
          "Prêmio baixo ou negativo: a renda fixa sem risco de crédito paga quase o mesmo que a bolsa.",
          "Compare o prêmio com o próprio histórico, mais do que com um número fixo."
        ]
      }
    ],
    traps: [
      ["Peso das commodities", "Petróleo e mineração pesam muito na bolsa brasileira; o lucro desses setores é cíclico e distorce o L/P do índice."],
      ["Lucro de um ano só", "Num ano de lucro excepcional o prêmio parece alto. Use lucro médio ou CAPE."],
      ["Juro nominal × real", "Compare o L/P com juro real (IPCA+), não com a Selic, porque o lucro das empresas acompanha a inflação no longo prazo."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["pl", "P/L do índice", "8"],
        ["real", "Juro real IPCA+ (% a.a.)", "7,2"]
      ],
      compute: ({ pl, real }) => {
        const lp = pl > 0 ? 100 / pl : NaN;
        return [
          ["L/P", kPct(lp, 1)],
          ["Prêmio", Number.isFinite(lp) ? `${mktNum(lp - real, 1)} p.p.` : "—"]
        ];
      }
    },
    live: "premio",
    related: ["pl", "inflacao-implicita", "dy-payout"],
    refs: ["Robert Shiller — Exuberância Irracional", "Howard Marks — O Mais Importante para o Investidor", "Bodie, Kane e Marcus — Investimentos"],
    sources: "Cotações e fundamentos (B3, CVM), taxas do Tesouro Direto."
  },
  {
    id: "fii-caprate",
    theme: "FIIs",
    title: "Cap rate e vacância",
    summary: "Vacância física contra financeira e o P/VP de tijolo e de papel.",
    lead: "Em fundos imobiliários de tijolo o que paga a conta é o aluguel líquido dos imóveis. Cap rate, vacância e o desconto sobre o valor patrimonial ajudam a separar fundo barato de fundo problemático.",
    formulas: [
      ["Cap rate = NOI anual ÷ Valor do imóvel", "NOI = aluguel recebido − custos do imóvel não repassados ao inquilino"],
      ["Cap rate implícito = NOI ÷ (Valor de mercado do fundo + Dívida − Caixa)", "O cap rate que você compra pelo preço da cota"],
      ["Vacância física = Área vaga ÷ ABL", "ABL = área bruta locável"],
      ["Vacância financeira = Aluguel perdido ÷ Aluguel potencial", "Inclui inadimplência e carências; mostra o impacto no caixa"]
    ],
    blocks: [
      {
        title: "Tijolo × papel",
        items: [
          "Tijolo: P/VP abaixo de 1 pode indicar desconto sobre os laudos, mas o valor patrimonial vem de avaliações anuais e pode estar desatualizado.",
          "Papel (CRI): o rendimento acompanha CDI ou IPCA mais spread. Veja indexador, LTV, garantias e concentração em devedores.",
          "Contratos atípicos (longos, com multa alta) dão previsibilidade; típicos são renegociados a cada revisional."
        ]
      },
      {
        title: "Tributação",
        text: "Rendimentos seguem isentos para pessoa física quando o fundo e o cotista cumprem os requisitos da lei (cotas negociadas em bolsa, pelo menos 100 cotistas e cotista com menos de 10% das cotas). Ganho na venda da cota paga 20%."
      }
    ],
    traps: [
      ["Renda mínima garantida", "Garantia do vendedor infla o rendimento por um período; depois dela o dividendo pode cair."],
      ["Vacância concentrada", "Um único inquilino grande saindo muda a vacância de uma vez. Veja a concentração de receita."],
      ["Rendimento × lucro", "FII distribui ao menos 95% do lucro caixa semestral; pagar acima disso por muito tempo consome reservas."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["noi", "NOI mensal (R$ mil)", "800"],
        ["valor", "Valor do imóvel (R$ mi)", "110"]
      ],
      compute: ({ noi, valor }) => [
        ["NOI anual", `R$ ${mktNum((noi * 12) / 1000, 1)} mi`],
        ["Cap rate", kPct(valor > 0 ? ((noi * 12) / 1000 / valor) * 100 : NaN)]
      ]
    },
    related: ["dy-payout", "duration"],
    refs: ["Alexandre Assaf Neto — Mercado Financeiro"],
    sources: "Informes mensais dos fundos (CVM e B3)."
  },
  {
    id: "paridade-juros",
    theme: "Câmbio",
    title: "Paridade de juros",
    summary: "Por que o dólar futuro é mais caro e como o dólar reage ao Copom e ao Fed.",
    lead: "O preço do dólar para uma data futura não é uma previsão: é o dólar de hoje corrigido pela diferença de juros entre Brasil e Estados Unidos. Essa mesma diferença explica boa parte da reação do câmbio às decisões dos bancos centrais.",
    formulas: [
      ["Dólar futuro = Dólar à vista × (1 + juro BR)^t ÷ (1 + juro EUA)^t", "Paridade coberta; t em anos"],
      ["Variação esperada ≈ juro BR − juro EUA", "Paridade descoberta: a teoria que falha com frequência"],
      ["Cupom cambial", "Juro em dólar no mercado brasileiro; inclui o risco-país"]
    ],
    blocks: [
      {
        title: "Leitura",
        items: [
          "Copom sobe a Selic: o diferencial aumenta, atrai capital e tende a valorizar o real, mantido o resto.",
          "Fed sobe os juros: o diferencial diminui e o dólar tende a subir aqui.",
          "Risco fiscal ou político eleva o prêmio de risco e pode anular o efeito do juro alto.",
          "Carry trade: tomar emprestado onde o juro é baixo e aplicar no real funciona enquanto o câmbio fica estável; quando a aversão a risco sobe, a saída é rápida."
        ]
      }
    ],
    traps: [
      ["Dólar futuro não é previsão", "A diferença entre o futuro e o à vista é custo de carregamento, não aposta do mercado."],
      ["Juro nominal × real", "O diferencial que atrai capital é o real; inflação alta aqui come parte dele."],
      ["Investimento no exterior", "Ao comprar ativos em dólar você troca risco de juros por risco cambial; o retorno em reais soma os dois."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["spot", "Dólar à vista (R$)", "5,40"],
        ["br", "Juro Brasil (% a.a.)", "13,5"],
        ["us", "Juro EUA (% a.a.)", "4"],
        ["meses", "Prazo (meses)", "12"]
      ],
      compute: ({ spot, br, us, meses }) => {
        const t = meses / 12;
        const fwd = spot * Math.pow(1 + br / 100, t) / Math.pow(1 + us / 100, t);
        return [
          ["Dólar futuro", kBRL(fwd)],
          ["Diferença", kPct(spot > 0 ? (fwd / spot - 1) * 100 : NaN)]
        ];
      }
    },
    related: ["inflacao-implicita", "premio-risco"],
    refs: ["Frederic Mishkin — Moeda, Bancos e Mercados Financeiros", "John C. Hull — Opções, Futuros e Outros Derivativos"],
    sources: "B3 (contratos de dólar e DI), Banco Central."
  },
  {
    id: "dividendos-jcp",
    theme: "Impostos",
    title: "Dividendos, JCP e a regra de 2026",
    summary: "Retenção de 10% acima de R$ 50 mil por mês, JCP a 17,5% e ganho de capital.",
    lead: "Desde 2026 dividendos deixaram de ser totalmente isentos para quem recebe valores altos, e o JCP passou a ter retenção maior. Para a maior parte dos investidores pessoa física, pouco muda; vale saber onde estão os limites.",
    formulas: [
      ["Dividendos: isentos até R$ 50 mil por mês, por empresa pagadora", "Acima disso, a empresa retém 10% sobre o total pago no mês (Lei 15.270/2025)"],
      ["JCP: IR retido na fonte de 17,5%", "Era 15% até 2025 (alteração da LC 224/2025)"],
      ["Ações: vendas até R$ 20 mil no mês são isentas", "Acima, 15% sobre o ganho em operações comuns; day trade paga 20% sem isenção"]
    ],
    blocks: [
      {
        title: "Dividendos acima de R$ 50 mil",
        items: [
          "A retenção de 10% é uma antecipação: entra como crédito na declaração anual.",
          "Vale por empresa pagadora e por pessoa física: R$ 40 mil de cada uma de duas empresas no mesmo mês não sofrem retenção.",
          "Quem tem renda total acima de R$ 600 mil no ano passa pelo imposto mínimo, com alíquota que sobe até 10% a partir de R$ 1,2 milhão, descontando o que já foi pago.",
          "Há um redutor para que a soma do imposto da empresa e da pessoa física não passe do limite da lei (34% para a maioria das empresas).",
          "Lucros de até 2025 com distribuição aprovada até 31/12/2025 ficaram fora da retenção, nas condições da lei."
        ]
      },
      {
        title: "Por que a empresa paga JCP",
        text: "O JCP é despesa dedutível: a empresa economiza até 34% de IR e CSLL sobre o valor, limitado à TJLP sobre o patrimônio. O acionista paga 17,5% na fonte, então ainda sobra ganho fiscal no conjunto. O preço da ação é ajustado na data ex pelo valor bruto."
      },
      {
        title: "Ganho de capital",
        items: [
          "Prejuízo em operações comuns só compensa lucro de operações comuns; day trade compensa day trade.",
          "DARF (código 6015) até o último dia útil do mês seguinte à venda com lucro tributável.",
          "ETFs de ações não têm a isenção de R$ 20 mil; FIIs pagam 20% sobre o ganho na venda."
        ]
      }
    ],
    traps: [
      ["Regras em discussão", "Há projetos no Congresso para mudar a tributação de dividendos. Confira a regra vigente antes de decisões grandes."],
      ["Isenção de R$ 20 mil", "O limite é sobre o valor total vendido no mês, não sobre o lucro."],
      ["Simples Nacional", "A aplicação da nova retenção a lucros de empresas do Simples ainda gera debate."]
    ],
    calc: {
      title: "Calcule",
      inputs: [
        ["div", "Dividendos de 1 empresa no mês (R$)", "60000"],
        ["jcp", "JCP bruto recebido (R$)", "1000"]
      ],
      compute: ({ div, jcp }) => {
        const ret = div > 50000 ? div * 0.1 : 0;
        return [
          ["Retenção dividendos", kBRL(ret)],
          ["JCP líquido", kBRL(jcp * (1 - 0.175))]
        ];
      }
    },
    related: ["dy-payout", "pl"],
    refs: ["Lei 15.270/2025", "Lei Complementar 224/2025", "Receita Federal — Perguntas e Respostas IRPF"],
    sources: "Lei 15.270/2025 e LC 224/2025 (Planalto). Regras conferidas em dezembro de 2026; podem mudar."
  }
];

/* ---------- Dados ao vivo usados nas fichas ---------- */
function knowledgeUniverse() {
  const map = new Map();
  ASSET_CATALOG.filter((a) => a.type === "Ações").forEach((a) =>
    map.set(a.ticker, { ticker: a.ticker, sector: a.sector, pl: a.pl, dy: a.dy, cap: (a.marketCapB || 0) * 1e9 })
  );
  Object.entries(rankingData.byTicker || {}).forEach(([t, v]) => {
    const f = v?.data;
    if (!f || !(f.marketCap > 0)) return;
    const prev = map.get(t) || {};
    if (prev.ticker || /^[A-Z]{4}\d{1,2}$/.test(t)) {
      map.set(t, {
        ticker: t,
        sector: prev.sector || YAHOO_SECTOR_PT[f.sector] || f.sector,
        pl: Number.isFinite(f.pl) ? f.pl : prev.pl,
        dy: Number.isFinite(f.dy) ? f.dy : prev.dy,
        cap: f.marketCap
      });
    }
  });
  // Uma classe por empresa (evita contar ITUB3 e ITUB4 duas vezes)
  const byCompany = new Map();
  [...map.values()].forEach((x) => {
    const k = x.ticker.slice(0, 4);
    if (!byCompany.has(k) || (byCompany.get(k).cap || 0) < (x.cap || 0)) byCompany.set(k, x);
  });
  return [...byCompany.values()].filter((x) => x.cap > 0);
}

function knowledgeMarketStats() {
  const u = knowledgeUniverse();
  let cap = 0, earn = 0, divs = 0, capDy = 0;
  u.forEach((x) => {
    if (x.pl > 0) {
      cap += x.cap;
      earn += x.cap / x.pl;
    }
    if (Number.isFinite(x.dy) && x.dy >= 0) {
      capDy += x.cap;
      divs += (x.cap * x.dy) / 100;
    }
  });
  const sectors = new Map();
  u.filter((x) => x.pl > 0 && x.pl < 200 && x.sector && x.sector !== "—").forEach((x) => {
    if (!sectors.has(x.sector)) sectors.set(x.sector, []);
    sectors.get(x.sector).push(x.pl);
  });
  const median = (a) => {
    const s = a.slice().sort((p, q) => p - q);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  return {
    count: u.length,
    lp: cap > 0 ? (earn / cap) * 100 : NaN,
    dy: capDy > 0 ? (divs / capDy) * 100 : NaN,
    sectors: [...sectors.entries()]
      .filter(([, v]) => v.length >= 2)
      .map(([name, v]) => ({ name, pl: median(v), n: v.length }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 8)
  };
}

async function loadKnowledgeLive() {
  if (!hasDataProxy()) return null;
  const payload = await toolCached("kn-tesouro", () => proxyFetch("/tesouro", {}, 25000), 3 * 3600 * 1000).catch(() => null);
  const titles = payload?.titulos || [];
  if (!titles.length) return null;
  const now = Date.now();
  const years = (d) => (new Date(`${d}T00:00:00`).getTime() - now) / (365.25 * 86400000);
  const pre = titles.filter((t) => t.tipo === "Tesouro Prefixado" && t.taxaCompra > 0 && years(t.vencimento) > 1);
  const ipca = titles.filter((t) => t.tipo === "Tesouro IPCA+" && t.taxaCompra > 0 && years(t.vencimento) > 1);
  // Par Prefixado × IPCA+ com vencimentos mais próximos (sem cupom)
  let pair = null;
  ipca.forEach((i) =>
    pre.forEach((p) => {
      const gap = Math.abs(years(i.vencimento) - years(p.vencimento));
      if (!pair || gap < pair.gap) pair = { gap, pre: p, ipca: i };
    })
  );
  // Juro real de referência: IPCA+ mais perto de 8 anos
  const real = ipca.slice().sort((a, b) => Math.abs(years(a.vencimento) - 8) - Math.abs(years(b.vencimento) - 8))[0] || null;
  return {
    dataBase: payload.dataBase,
    breakeven: pair
      ? {
          pre: pair.pre,
          ipca: pair.ipca,
          value: ((1 + pair.pre.taxaCompra / 100) / (1 + pair.ipca.taxaCompra / 100) - 1) * 100
        }
      : null,
    real
  };
}

const kYear = (d) => String(d || "").slice(0, 4);
const kDate = (d) => (d ? d.split("-").reverse().join("/") : "");

function liveBlockHTML(kind, live) {
  const m = knowledgeMarketStats();
  const real = live?.real;
  const realTxt = real ? `IPCA+ ${kYear(real.vencimento)}` : "";
  const rows = (cells) => `<div class="kn-live-grid">${cells.map(([l, v, cls]) => `<div><span>${l}</span><b class="${cls || ""}">${v}</b></div>`).join("")}</div>`;
  const wrap = (src, body, note) =>
    `<div class="kn-live"><div class="kn-live-top"><span class="kn-live-label">Ao vivo no app</span><span class="kn-live-src">${src}</span></div>${body}${note ? `<p class="kn-live-note">${note}</p>` : ""}</div>`;

  if (kind === "breakeven") {
    const b = live?.breakeven;
    if (!b) return "";
    return wrap(
      `Tesouro Direto · ${kDate(live.dataBase)}`,
      rows([
        [`Prefixado ${kYear(b.pre.vencimento)}`, kPct(b.pre.taxaCompra)],
        [`IPCA+ ${kYear(b.ipca.vencimento)}`, kPct(b.ipca.taxaCompra)],
        ["Implícita", kPct(b.value), "kn-gold"]
      ]),
      "Taxas de compra do Tesouro Direto, nos vencimentos mais próximos entre os dois títulos sem cupom."
    );
  }
  if (kind === "pl") {
    const sec = m.sectors.length
      ? `<div class="kn-table">
          <div class="kn-tr kn-th"><span>Setor</span><span>P/L mediano</span><span>Empresas</span></div>
          ${m.sectors.map((s) => `<div class="kn-tr"><span>${escapeHtml(s.name)}</span><span>${kX(s.pl)}</span><span>${s.n}</span></div>`).join("")}
        </div>`
      : "";
    return (
      (sec
        ? `<div class="card kn-block"><h3>Referência por setor</h3><p class="ins-card-sub">Mediana do P/L positivo das empresas acompanhadas pelo app</p>${sec}</div>`
        : "") +
      (Number.isFinite(m.lp)
        ? wrap(
            `${m.count} empresas · Tesouro`,
            rows([
              ["L/P do conjunto", kPct(m.lp, 1)],
              [realTxt ? `Juro real ${realTxt}` : "Juro real", real ? kPct(real.taxaCompra) : "—"],
              ["Diferença", real ? `${mktNum(m.lp - real.taxaCompra, 1)} p.p.` : "—", "kn-gold"]
            ]),
            "L/P ponderado por valor de mercado das ações que o app acompanha (não é o Ibovespa oficial)."
          )
        : "")
    );
  }
  if (kind === "dy" && Number.isFinite(m.dy)) {
    return wrap(
      `${m.count} empresas · Tesouro`,
      rows([
        ["DY do conjunto", kPct(m.dy)],
        [realTxt ? `Juro real ${realTxt}` : "Juro real", real ? kPct(real.taxaCompra) : "—"],
        ["Diferença", real ? `${mktNum(m.dy - real.taxaCompra, 1)} p.p.` : "—", "kn-gold"]
      ]),
      "DY de 12 meses ponderado por valor de mercado das ações que o app acompanha."
    );
  }
  if (kind === "premio" && Number.isFinite(m.lp) && real) {
    return wrap(
      `${m.count} empresas · ${realTxt}`,
      rows([
        ["L/P do conjunto", kPct(m.lp, 1)],
        [`Juro real ${realTxt}`, kPct(real.taxaCompra)],
        ["Prêmio", `${mktNum(m.lp - real.taxaCompra, 1)} p.p.`, "kn-gold"]
      ]),
      "L/P ponderado por valor de mercado das ações que o app acompanha, contra a taxa de compra do Tesouro IPCA+."
    );
  }
  return "";
}

/* ---------- Lista e ficha ---------- */
function renderKnowledgeList() {
  const q = normSearch(document.getElementById("lib-note-search")?.value);
  renderPills("lib-note-themes", NOTE_THEMES, libState.noteTheme, "data-note-theme");
  const list = KNOWLEDGE_NOTES.filter(
    (n) =>
      (libState.noteTheme === "Todos" || n.theme === libState.noteTheme) &&
      (!q || normSearch(`${n.title} ${n.summary} ${n.lead} ${n.formulas.map((f) => f.join(" ")).join(" ")}`).includes(q))
  );
  document.getElementById("lib-note-list").innerHTML = list.length
    ? list
        .map(
          (n) => `
      <button type="button" class="kn-row" data-note-open="${n.id}">
        <span class="kn-row-text">
          <span class="kn-row-theme">${escapeHtml(n.theme)}</span>
          <span class="kn-row-title">${escapeHtml(n.title)}</span>
          <span class="kn-row-sub">${escapeHtml(n.summary)}</span>
        </span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>
      </button>`
        )
        .join("")
    : `<p class="ins-card-sub kn-none">Nenhuma ficha encontrada.</p>`;
  renderDailyData();
}

function renderDailyData() {
  const el = document.getElementById("lib-daily-data");
  const b = libState.live?.breakeven;
  if (!el) return;
  if (!b || (libState.noteTheme !== "Todos" && libState.noteTheme !== "Juros e macro")) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `
    <button type="button" class="kn-daily" data-note-open="inflacao-implicita">
      <span class="kn-live-top"><span class="kn-live-label">Dado do dia · Juros e macro</span><span class="kn-live-src">Tesouro Direto</span></span>
      <span class="kn-daily-label">Inflação implícita · vencimento ${kYear(b.ipca.vencimento)}</span>
      <span class="kn-daily-value">${kPct(b.value)} <small>a.a.</small></span>
      <span class="kn-daily-note">Prefixado ${kYear(b.pre.vencimento)} a ${kPct(b.pre.taxaCompra)} contra IPCA+ ${kYear(b.ipca.vencimento)} a ${kPct(b.ipca.taxaCompra)}</span>
    </button>`;
}

function calcHTML(n) {
  if (!n.calc) return "";
  return `
    <div class="card kn-block kn-calc" data-calc-note="${n.id}">
      <h3>${escapeHtml(n.calc.title)}</h3>
      <div class="kn-calc-inputs">
        ${n.calc.inputs
          .map(
            ([k, label, def]) => `
          <div class="form-group">
            <label for="kn-in-${k}">${escapeHtml(label)}</label>
            <input type="text" inputmode="decimal" id="kn-in-${k}" data-calc-key="${k}" class="input-field" value="${escapeHtml(def)}" />
          </div>`
          )
          .join("")}
      </div>
      <div class="kn-calc-out" id="kn-calc-out"></div>
    </div>`;
}

function updateNoteCalc() {
  const n = KNOWLEDGE_NOTES.find((x) => x.id === libState.currentNoteId);
  const out = document.getElementById("kn-calc-out");
  if (!n?.calc || !out) return;
  const vals = {};
  document.querySelectorAll("[data-calc-key]").forEach((i) => (vals[i.getAttribute("data-calc-key")] = kNum(i.value)));
  let res = [];
  try {
    res = n.calc.compute(vals);
  } catch (e) {}
  out.innerHTML = res.map(([l, v]) => `<div><span>${escapeHtml(l)}</span><b>${escapeHtml(v)}</b></div>`).join("");
}

function openKnowledgeNote(id) {
  const n = KNOWLEDGE_NOTES.find((x) => x.id === id);
  if (!n) return;
  libState.currentNoteId = id;
  document.getElementById("note-theme-sub").textContent = n.theme;
  const related = n.related.map((r) => KNOWLEDGE_NOTES.find((x) => x.id === r)).filter(Boolean);
  document.getElementById("knowledge-note-body").innerHTML = `
    <div class="kn-head">
      <span class="kn-theme-pill">${escapeHtml(n.theme)}</span>
      <h2>${escapeHtml(n.title)}</h2>
      <p>${escapeHtml(n.lead)}</p>
    </div>
    <div class="kn-formulas">
      <span class="kn-live-label">Fórmulas</span>
      ${n.formulas.map(([f, note]) => `<div class="kn-formula"><b>${escapeHtml(f)}</b><span>${escapeHtml(note)}</span></div>`).join("")}
    </div>
    ${calcHTML(n)}
    ${n.blocks
      .map(
        (b) => `
      <div class="card kn-block">
        <h3>${escapeHtml(b.title)}</h3>
        ${b.text ? `<p>${escapeHtml(b.text)}</p>` : ""}
        ${b.items ? `<ul class="kn-list">${b.items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>` : ""}
      </div>`
      )
      .join("")}
    <div class="card kn-block">
      <h3>Quando o número engana</h3>
      ${n.traps.map(([t, txt]) => `<div class="kn-trap"><b>${escapeHtml(t)}</b><span>${escapeHtml(txt)}</span></div>`).join("")}
    </div>
    <div id="kn-live-slot">${n.live ? liveBlockHTML(n.live, libState.live) : ""}</div>
    ${
      related.length
        ? `<div class="kn-related"><h3>Veja também</h3><div class="kn-related-grid">${related
            .map((r) => `<button type="button" class="kn-related-card" data-note-open="${r.id}"><span>${escapeHtml(r.theme)}</span><b>${escapeHtml(r.title)}</b></button>`)
            .join("")}</div></div>`
        : ""
    }
    ${n.refs?.length ? `<div class="card kn-block"><h3>Para aprofundar</h3><ul class="kn-list">${n.refs.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul></div>` : ""}
    <p class="ins-card-sub tool-notes">Fontes: ${escapeHtml(n.sources)} Conteúdo informativo, não é recomendação de investimento.</p>`;
  updateNoteCalc();
  switchActiveView("knowledge-note");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (n.live && !libState.live) refreshKnowledgeLive();
}

async function refreshKnowledgeLive() {
  const live = await loadKnowledgeLive().catch(() => null);
  if (!live) return;
  libState.live = live;
  renderDailyData();
  const n = KNOWLEDGE_NOTES.find((x) => x.id === libState.currentNoteId);
  const slot = document.getElementById("kn-live-slot");
  if (n?.live && slot && document.getElementById("view-knowledge-note").classList.contains("active")) slot.innerHTML = liveBlockHTML(n.live, live);
}

/* ---------- Abertura e eventos ---------- */
function setLibraryTab(tab) {
  libState.tab = tab;
  document.querySelectorAll("[data-lib-tab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-lib-tab") === tab));
  document.getElementById("lib-panel-livros").classList.toggle("hidden", tab !== "livros");
  document.getElementById("lib-panel-conhecimento").classList.toggle("hidden", tab !== "conhecimento");
  if (tab === "conhecimento") {
    renderKnowledgeList();
    if (!libState.live) refreshKnowledgeLive();
  }
  renderLibraryBooks();
}

async function openLibraryView(tab = "livros", returnTo = "menu") {
  state.libraryReturnView = returnTo;
  switchActiveView("library");
  window.scrollTo({ top: 0, behavior: "smooth" });
  setLibraryTab(tab);
  await loadBooks();
  renderLibraryBooks();
}

function initLibrary() {
  const addBtn = document.getElementById("btn-add-book");
  if (!addBtn) return;
  addBtn.dataset.label = addBtn.innerHTML;
  const fileInput = document.getElementById("lib-file-input");
  addBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) addBookFiles(fileInput.files);
    fileInput.value = "";
  });
  document.querySelectorAll("[data-lib-tab]").forEach((b) => b.addEventListener("click", () => setLibraryTab(b.getAttribute("data-lib-tab"))));
  document.getElementById("lib-book-search").addEventListener("input", renderLibraryBooks);
  document.getElementById("lib-note-search").addEventListener("input", renderKnowledgeList);
  document.getElementById("view-library").addEventListener("click", (e) => {
    const bt = e.target.closest("[data-book-theme]");
    if (bt) {
      libState.bookTheme = bt.getAttribute("data-book-theme");
      renderLibraryBooks();
      return;
    }
    const nt = e.target.closest("[data-note-theme]");
    if (nt) {
      libState.noteTheme = nt.getAttribute("data-note-theme");
      renderKnowledgeList();
      return;
    }
    const book = e.target.closest("[data-book-open]");
    if (book) return openBookDetail(book.getAttribute("data-book-open"));
    const note = e.target.closest("[data-note-open]");
    if (note) openKnowledgeNote(note.getAttribute("data-note-open"));
  });
  document.getElementById("view-knowledge-note").addEventListener("click", (e) => {
    const note = e.target.closest("[data-note-open]");
    if (note) openKnowledgeNote(note.getAttribute("data-note-open"));
  });
  document.getElementById("knowledge-note-body").addEventListener("input", (e) => {
    if (e.target.matches("[data-calc-key]")) updateNoteCalc();
  });
  document.getElementById("btn-read-book").addEventListener("click", () => useBookFile("read"));
  document.getElementById("btn-download-book").addEventListener("click", () => useBookFile("download"));
  document.getElementById("btn-edit-book").addEventListener("click", () => openBookEditModal(libState.currentBookId));
  document.getElementById("btn-close-book-modal").addEventListener("click", closeBookEditModal);
  document.getElementById("book-edit-modal").addEventListener("click", (e) => {
    if (e.target.id === "book-edit-modal") closeBookEditModal();
  });
  document.getElementById("btn-save-book").addEventListener("click", saveBookEdit);
  document.getElementById("btn-delete-book").addEventListener("click", deleteBook);
  document.getElementById("btn-back-from-library").addEventListener("click", () => {
    const v = state.libraryReturnView || "menu";
    if (v === "insights") renderInsightsHub();
    switchActiveView(v);
  });
  document.getElementById("btn-back-from-book").addEventListener("click", () => {
    renderLibraryBooks();
    switchActiveView("library");
  });
  document.getElementById("btn-back-from-note").addEventListener("click", () => switchActiveView("library"));
  document.getElementById("btn-open-library-insights")?.addEventListener("click", () => openLibraryView("livros", "insights"));
}

function syncInsightsTogglesUI() {
  const map = [
    ["toggle-ins-weekly-report", "weeklyReport"],
    ["toggle-ins-market-close", "marketClose"],
    ["toggle-ins-asset-variation", "assetVariation"],
    ["toggle-ins-dividends", "dividends"],
    ["toggle-ins-asset-news", "assetNews"],
    ["toggle-ins-buy-sell", "buyOrSell"]
  ];
  for (const [id, prefKey] of map) {
    const el = document.getElementById(id);
    if (el) el.checked = Boolean(state.insightsPrefs[prefKey]);
  }
}

function updatePushStatusBanner() {
  const banner = document.getElementById("push-permission-banner");
  const statusText = document.getElementById("push-status-text");
  const btn = document.getElementById("btn-enable-mobile-push");
  if (!banner || !statusText || !btn) return;

  if (!("Notification" in window)) {
    statusText.textContent = "Adicione o app à Tela de Início do celular para receber notificações";
    btn.textContent = "PWA";
    return;
  }

  if (Notification.permission === "granted") {
    banner.classList.add("push-granted");
    statusText.textContent = "Notificações ativas no celular (relatórios, proventos e alertas)";
    btn.textContent = "Ativo ✓";
    btn.classList.add("is-active-push");
  } else if (Notification.permission === "denied") {
    statusText.textContent = "Permissão bloqueada nas configurações do navegador/celular";
    btn.textContent = "Bloqueado";
  } else {
    statusText.textContent = "Ative para receber alertas diretamente na tela do celular";
    btn.textContent = "Ativar";
  }
}

async function requestMobilePushPermission() {
  if (!("Notification" in window)) {
    showToast("Instale o PWA na Tela de Início do celular para habilitar push.");
    return false;
  }
  const perm = await Notification.requestPermission();
  updatePushStatusBanner();
  if (perm === "granted") {
    await sendNativeMobileNotification(
      "Investe · Alertas Ativados",
      "Você receberá no celular: relatório toda segunda às 14h, fechamento do pregão, proventos e sinais de compra/venda.",
      "investe-welcome-push"
    );
    return true;
  } else {
    showToast("Permissão de notificação não concedida.");
    return false;
  }
}

async function sendNativeMobileNotification(title, body, tag = "investe-alert", url = "./index.html#insights") {
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && reg.showNotification) {
          await reg.showNotification(title, {
            body,
            icon: "./icons/icon-192x192.png",
            badge: "./icons/favicon-32x32.png",
            tag,
            renotify: true,
            vibrate: [180, 90, 180],
            data: { url } // notícia: toque abre a matéria
          });
          return;
        }
      }
      new Notification(title, { body, tag });
    }
  } catch (e) {
    console.warn("Erro ao exibir notificação push:", e);
  }
}

function openWeeklyPortfolioReportModal() {
  const modal = document.getElementById("insights-report-modal");
  const titleEl = document.getElementById("insights-modal-title");
  const bodyEl = document.getElementById("insights-modal-body");
  if (!modal || !titleEl || !bodyEl) return;

  const positions = getEnrichedPositions();
  const totalCurrent = positions.reduce((acc, p) => acc + p.currentTotal, 0);
  const totalInvested = positions.reduce((acc, p) => acc + p.totalCost, 0);
  const profit = totalCurrent - totalInvested;
  const profitPct = totalInvested > 0 ? (profit / totalInvested) * 100 : 0;

  const portfolioName = state.portfolios.find((p) => p.id === state.activePortfolioId)?.name || "Carteira";
  const topAsset = [...positions].sort((a, b) => b.currentTotal - a.currentTotal)[0];

  const todayISO = localISODate();
  const myTickers = new Set(positions.map((p) => p.ticker));
  const upcomingDivs = getDividendEvents()
    .filter((ev) => myTickers.has(ev.ticker) && ev.dataPgto >= todayISO)
    .sort((a, b) => a.dataPgto.localeCompare(b.dataPgto))
    .slice(0, 4);

  titleEl.textContent = `Relatório Semanal · ${portfolioName}`;
  bodyEl.innerHTML = `
    <div class="ins-card-sub">Consolidado automático · Segunda-feira, 14h</div>
    <div class="ins-report-kpi-grid">
      <div class="ins-report-kpi-box">
        <span>Patrimônio Atual</span>
        <strong>${fmtBRL(totalCurrent)}</strong>
      </div>
      <div class="ins-report-kpi-box">
        <span>Resultado Acumulado</span>
        <strong style="color:${profit >= 0 ? "#1b8a5a" : "#c93b3b"}">${profit >= 0 ? "+" : ""}${fmtBRL(profit)} (${profitPct.toFixed(2).replace(".", ",")}%)</strong>
      </div>
    </div>
    <div class="ins-report-section-box">
      <h4>Destaque da Carteira</h4>
      <p>${
        topAsset
          ? `<strong>${topAsset.ticker}</strong> lidera a carteira com <strong>${fmtBRL(topAsset.currentTotal)}</strong> (${
              totalCurrent > 0 ? ((topAsset.currentTotal / totalCurrent) * 100).toFixed(1).replace(".", ",") : "0,0"
            }% do total).`
          : "Adicione ativos na carteira para acompanhar a distribuição detalhada toda segunda-feira às 14h."
      }</p>
    </div>
    <div class="ins-report-section-box">
      <h4>Próximos Proventos Provisionados</h4>
      <p>${
        upcomingDivs.length > 0
          ? upcomingDivs
              .map((d) => `• <strong>${d.ticker}</strong> (${d.kind}): ${fmtCurrency(d.amount, d.currency)}/cota em ${d.dataPgto.split("-").reverse().join("/")}`)
              .join("<br>")
          : "Nenhum provento provisionado para os ativos atuais nos próximos dias."
      }</p>
    </div>
  `;

  modal.classList.remove("hidden");
}

function openMarketClosingModal(region = "BR") {
  const modal = document.getElementById("insights-report-modal");
  const titleEl = document.getElementById("insights-modal-title");
  const bodyEl = document.getElementById("insights-modal-body");
  if (!modal || !titleEl || !bodyEl) return;

  const isBR = region === "BR";
  const keys = isBR ? ["IBOV", "IFIX", "IDIV", "SMLL", "IBRX100"] : ["SP500", "NDX", "DJI", "RUT"];

  titleEl.textContent = isBR ? "Fechamento do Pregão · B3" : "Fechamento de Nova York · EUA";
  bodyEl.innerHTML = `
    <div class="ins-card-sub">Resumo consolidado ao fim do pregão</div>
    ${keys
      .map((k) => {
        const idx = MARKET_INDICES_CATALOG[k];
        const isPos = idx.changePct >= 0;
        return `
          <div class="ins-report-section-box" style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <strong>${idx.code}</strong>
              <div class="ins-card-sub">${idx.name}</div>
            </div>
            <div style="text-align:right;">
              <strong>${fmtIndexNumber(idx.points)} pts</strong>
              <div style="font-size:12px;font-weight:700;color:${isPos ? "#1b8a5a" : "#c93b3b"};">
                ${isPos ? "▲" : "▼"} ${Math.abs(idx.changePct).toFixed(2).replace(".", ",")}%
              </div>
            </div>
          </div>`;
      })
      .join("")}
  `;
  modal.classList.remove("hidden");
}

function evaluateInsightsPushTriggers() {
  const now = new Date();
  const dayOfWeek = now.getDay(); // 1 = Segunda-feira
  const hour = now.getHours();
  const todayISO = localISODate(now); // data local (UTC virava o dia seguinte após as 21h)
  let dirty = false;

  // Limpa chaves de notificação de dias anteriores para o armazenamento não crescer para sempre
  for (const bucket of ["targetSignalKeys", "indexAlertKeys"]) {
    const map = state.lastNotifiedState[bucket] || {};
    for (const key of Object.keys(map)) {
      if (!key.endsWith(todayISO)) {
        delete map[key];
        dirty = true;
      }
    }
    state.lastNotifiedState[bucket] = map;
  }

  // 1) Relatório semanal toda segunda-feira às 14h
  if (state.insightsPrefs.weeklyReport && dayOfWeek === 1 && hour >= 14) {
    if (state.lastNotifiedState.weeklyReportKey !== todayISO) {
      state.lastNotifiedState.weeklyReportKey = todayISO;
      dirty = true;
      sendNativeMobileNotification(
        "Relatório Semanal da Carteira · 14h",
        "Seu resumo de segunda-feira está pronto. Toque para conferir rentabilidade e proventos.",
        `weekly-${todayISO}`
      );
    }
  }

  // 2) Fechamento do mercado no fim de cada pregão (dias úteis >= 18h)
  if (state.insightsPrefs.marketClose && dayOfWeek >= 1 && dayOfWeek <= 5 && hour >= 18 && MARKET_INDICES_CATALOG.IBOV.isLive) {
    if (state.lastNotifiedState.marketCloseBRKey !== todayISO) {
      state.lastNotifiedState.marketCloseBRKey = todayISO;
      dirty = true;
      const ibov = MARKET_INDICES_CATALOG.IBOV;
      const sp = MARKET_INDICES_CATALOG.SP500;
      sendNativeMobileNotification(
        "Fechamento do Mercado · Pregão Encerrado",
        `IBOV ${fmtIndexNumber(ibov.points)} (${ibov.changePct >= 0 ? "+" : ""}${ibov.changePct.toFixed(2)}%) · S&P 500 ${fmtIndexNumber(sp.points)} (${sp.changePct >= 0 ? "+" : ""}${sp.changePct.toFixed(2)}%)`,
        `close-${todayISO}`
      );
    }
  }

  // 3) Variação dos ativos da carteira
  const positions = getEnrichedPositions();
  if (state.insightsPrefs.assetVariation && positions.length > 0) {
    for (const pos of positions) {
      const currentPrice = pos.live?.price || 0;
      if (currentPrice <= 0) continue;
      const prevPrice = state.lastNotifiedState.quotes[pos.ticker];
      if (typeof prevPrice === "number" && prevPrice > 0 && prevPrice !== currentPrice) {
        const diffPct = ((currentPrice - prevPrice) / prevPrice) * 100;
        if (Math.abs(diffPct) >= 0.5) {
          sendNativeMobileNotification(
            `${pos.ticker} oscilou ${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(2).replace(".", ",")}%`,
            `Cotação atualizada: ${fmtAssetPrice(currentPrice, pos.type)} (anterior ${fmtAssetPrice(prevPrice, pos.type)}).`,
            `var-${pos.ticker}`
          );
        }
      }
      state.lastNotifiedState.quotes[pos.ticker] = currentPrice;
      dirty = true;
    }
  }

  // 4) Proventos que caíram hoje nos ativos da carteira
  // Antes usava a quantidade de hoje: avisava (e somava) provento de ação comprada depois da Data Com.
  // Agora vale a quantidade que você tinha na Data Com, como na corretora; JCP já sai líquido de IR.
  if (state.insightsPrefs.dividends) {
    const map = state.lastNotifiedState.dividendsPaidKeys || {};
    // Guarda só os últimos 60 dias de avisos
    const cutoff = localISODate(new Date(Date.now() - 60 * 86400000));
    for (const key of Object.keys(map)) {
      const d = key.match(/\d{4}-\d{2}-\d{2}/)?.[0];
      if (!d || d < cutoff) {
        delete map[key];
        dirty = true;
      }
    }
    state.lastNotifiedState.dividendsPaidKeys = map;
    const heldTickers = new Set(state.transactions.map((tx) => String(tx.ticker || "").toUpperCase()));
    for (const ev of getDividendEvents()) {
      if (ev.dataPgto !== todayISO || !heldTickers.has(ev.ticker)) continue;
      const qty = getHeldQty(ev.ticker, ev.dataCom);
      if (!(qty > 0)) continue;
      const divKey = `${ev.ticker}-${ev.dataPgto}-${ev.kind}-${ev.amount}`;
      if (map[divKey]) continue;
      map[divKey] = true;
      dirty = true;
      const isJcp = /JSCP|JCP|juros sobre/i.test(ev.kind || "");
      const total = ev.amount * qty * (isJcp ? 0.825 : 1);
      sendNativeMobileNotification(
        `Caiu provento · ${ev.ticker}`,
        `${ev.kind}: ${fmtCurrency(total, ev.currency)} na conta hoje (${fmtCotas(qty)} × ${fmtPerShare(ev.amount, ev.currency)}${isJcp ? ", líquido de IR" : ""}).`,
        `div-${divKey}`
      );
    }
  }

  // 4b) Notícias dos ativos da carteira (assíncrono, no máximo a cada 30 min)
  if (state.insightsPrefs.assetNews) checkPortfolioNews();

  // 5) Preço alvo atingido (Comprar ou Vender)
  if (state.insightsPrefs.buyOrSell) {
    const targets = getTargetRowsData();
    for (const row of targets) {
      if (row.signal === "Comprar" || row.signal === "Vender") {
        const sigKey = `${row.ticker}-${row.signal}-${todayISO}`;
        if (!state.lastNotifiedState.targetSignalKeys[sigKey]) {
          state.lastNotifiedState.targetSignalKeys[sigKey] = true;
          dirty = true;
          sendNativeMobileNotification(
            `Sinal de ${row.signal.toUpperCase()} · ${row.ticker}`,
            `${row.ticker} está em ${fmtAssetPrice(row.currentPrice, row.type)} frente ao preço alvo de ${fmtAssetPrice(row.targetPrice, row.type)}.`,
            sigKey
          );
        }
      }
    }
  }

  // 6) Alertas de oscilação dos índices (o botão existia na tela, mas nunca disparava nada)
  const INDEX_ALERT_THRESHOLD = 1.5; // % no dia
  for (const [key, idx] of Object.entries(MARKET_INDICES_CATALOG)) {
    if (!idx.isLive) continue; // só alerta com dados reais (os valores iniciais são de exemplo)
    if (state.insightsPrefs.indexAlerts?.[key] === false) continue;
    if (Math.abs(idx.changePct) < INDEX_ALERT_THRESHOLD) continue;
    const direction = idx.changePct >= 0 ? "alta" : "queda";
    const alertKey = `${key}-${direction}-${todayISO}`;
    if (state.lastNotifiedState.indexAlertKeys[alertKey]) continue;
    state.lastNotifiedState.indexAlertKeys[alertKey] = true;
    dirty = true;
    sendNativeMobileNotification(
      `${idx.code} em ${direction} de ${Math.abs(idx.changePct).toFixed(2).replace(".", ",")}%`,
      `${idx.name} está em ${fmtIndexNumber(idx.points)} pontos hoje.`,
      `idx-${alertKey}`
    );
  }

  if (dirty) {
    saveInsightsPreferences();
  }
}

/* NOTÍCIAS DOS ATIVOS DA CARTEIRA
   A cada 30 min (com o app aberto) busca no Google Notícias, pelo servidor de dados, as manchetes dos
   últimos dias de cada ativo da carteira. Só conta a manchete que cita o ticker ou o nome da empresa
   (evita listas genéricas) e avisa só o que é novo. Na primeira vez só memoriza, para não chover aviso. */
const NEWS_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const NEWS_SEEN_KEY_TTL_DAYS = 10;
const NEWS_TICKER_GAP_MS = 3 * 3600 * 1000;
// Assuntos que não mexem com o investimento (vagas, promoções de shopping, eventos, esportes...)
const NEWS_IGNORE_RE = /\b(vagas?|emprego|estagio|trainee|concurso|promocao|promocoes|cupom|sorteio|black friday|horario de funcionamento|natal|show|ingresso|futebol|campeonato|patrocinio)\b/;
const newsCheckState = { running: false, lastAt: 0 };

function plainText(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// "Itaú Unibanco PN" -> "Itaú Unibanco"; "Caixa Seguridade ON" -> "Caixa Seguridade"
function companyShortName(ticker) {
  const info = getAssetInfo(ticker) || {};
  const name = String(info.name || "")
    .replace(/\b(ON|PN|PNA|PNB|UNT|Unit|N1|N2|NM|ED|EJ|S\.?A\.?)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name || name.toUpperCase() === ticker || name.length < 3) return "";
  return name;
}

function newsHash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}

async function checkPortfolioNews(force = false) {
  if (newsCheckState.running || !hasDataProxy()) return;
  if (!force && Date.now() - newsCheckState.lastAt < NEWS_CHECK_INTERVAL_MS) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  newsCheckState.running = true;
  newsCheckState.lastAt = Date.now();
  try {
    const seen = state.lastNotifiedState.newsSeenKeys || {};
    const tickerAt = state.lastNotifiedState.newsTickerAt || {};
    const firstRun = !state.lastNotifiedState.newsSeeded;
    const cutoffMs = Date.now() - NEWS_SEEN_KEY_TTL_DAYS * 86400000;
    for (const [k, at] of Object.entries(seen)) if (!(at > cutoffMs)) delete seen[k];

    const tickers = [...new Set(getConsolidatedPositions().filter((p) => p.qty > 0 && B3_TYPES.includes(p.type)).map((p) => p.ticker))].slice(0, 15);
    for (const ticker of tickers) {
      const name = companyShortName(ticker);
      const isFund = /11$/.test(ticker) && getAssetInfo(ticker).type !== "Ações";
      const q = name && !isFund ? `"${ticker}" OR "${name}"` : `"${ticker}"`;
      const data = await proxyFetch("/noticias", { q, dias: 2 }, 15000);
      const items = Array.isArray(data?.items) ? data.items : [];
      const nameKey = plainText(name);
      const fresh = [];
      for (const it of items) {
        const title = String(it.title || "").trim();
        if (!title) continue;
        const t = plainText(title);
        // Só manchetes que citam o ativo, e sem assunto que não mexe com o investimento
        if (!t.includes(ticker.toLowerCase()) && !(nameKey && !isFund && t.includes(nameKey))) continue;
        if (NEWS_IGNORE_RE.test(t)) continue;
        const published = Date.parse(it.publishedAt || "");
        if (Number.isFinite(published) && Date.now() - published > 36 * 3600000) continue;
        const key = newsHash(`${ticker}|${t}`);
        if (seen[key] || fresh.some((f) => f.key === key)) continue;
        fresh.push({ key, title, source: it.source || "", link: /^https?:\/\//.test(it.link || "") ? it.link : "" });
      }
      if (!fresh.length) continue;
      // No máximo 1 aviso por ativo a cada 3 h; o que chegar no intervalo vai junto no próximo aviso
      const lastAt = tickerAt[ticker] || 0;
      if (!firstRun && Date.now() - lastAt < NEWS_TICKER_GAP_MS) continue;
      fresh.forEach((f) => (seen[f.key] = Date.now()));
      if (firstRun) continue;
      tickerAt[ticker] = Date.now();
      // Fato relevante / comunicado oficial na frente
      fresh.sort((a, b) => Number(/fato relevante|comunicado/i.test(b.title)) - Number(/fato relevante|comunicado/i.test(a.title)));
      const top = fresh[0];
      const title = fresh.length === 1 ? `Notícia · ${ticker}` : `${fresh.length} notícias · ${ticker}`;
      const body = `${top.title}${top.source ? ` (${top.source})` : ""}${fresh.length > 1 ? ` e mais ${fresh.length - 1}` : ""}`;
      sendNativeMobileNotification(title, body, `news-${ticker}-${newsHash(top.title)}`, top.link || "./index.html#insights");
    }
    state.lastNotifiedState.newsSeenKeys = seen;
    state.lastNotifiedState.newsTickerAt = tickerAt;
    state.lastNotifiedState.newsSeeded = true;
    saveInsightsPreferences();
  } finally {
    newsCheckState.running = false;
  }
}

function initInsightsEngine() {
  document.getElementById("btn-back-from-insights")?.addEventListener("click", () => {
    switchActiveView(state.insightsReturnView || "home");
  });

  document.getElementById("btn-enable-mobile-push")?.addEventListener("click", () => {
    requestMobilePushPermission();
  });

  document.getElementById("btn-open-weekly-report")?.addEventListener("click", () => {
    openWeeklyPortfolioReportModal();
  });

  document.getElementById("btn-test-push-now")?.addEventListener("click", async () => {
    if ("Notification" in window && Notification.permission !== "granted") {
      await requestMobilePushPermission();
      return;
    }
    await sendNativeMobileNotification(
      "Investe · Relatório & Alertas",
      "Notificação push funcionando no seu celular! Relatório toda segunda às 14h, proventos e sinais ativos.",
      `test-push-${Date.now()}`
    );
    showToast("Notificação enviada para o celular!");
  });

  document.getElementById("btn-open-market-panel")?.addEventListener("click", () => {
    renderMarketPanelView();
    switchActiveView("insights-market");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  document.getElementById("btn-back-from-market")?.addEventListener("click", () => {
    switchActiveView("insights");
  });

  document.querySelectorAll("[data-market-region]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.marketRegion = btn.getAttribute("data-market-region");
      document.querySelectorAll("[data-market-region]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-market-region") === state.marketRegion);
      });
      renderMarketPanelView();
    });
  });

  initInsightsToolsListeners();

  // Painel Mercado: abrir indicador, ação dos rankings ou a tela de Rankings
  document.getElementById("mkt-panel-content")?.addEventListener("click", (e) => {
    const tile = e.target.closest("[data-mkt-open]");
    if (tile) {
      state.mktReturnView = "insights-market";
      openMarketIndicatorView(tile.getAttribute("data-mkt-open"));
      return;
    }
    const row = e.target.closest("[data-mkt-ticker]");
    if (row) {
      openAssetDetailView(row.getAttribute("data-mkt-ticker"), "insights-market");
      return;
    }
    if (e.target.closest("[data-mkt-rankings]")) openRankingsHub("acoes", "insights-market");
  });

  document.getElementById("btn-back-from-indicator")?.addEventListener("click", () => {
    const back = state.mktReturnView || "insights-market";
    if (back === "insights-market") renderMarketPanelView();
    else renderInsightsHub();
    switchActiveView(back);
  });

  document.querySelectorAll("[data-mkt-hist]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mktIndicatorPeriod = btn.getAttribute("data-mkt-hist");
      renderMarketIndicatorView();
    });
  });

  document.getElementById("toggle-mkt-notify")?.addEventListener("change", (e) => {
    const idxKey = MKT_INDICATORS[state.mktIndicatorKey]?.idxKey;
    if (!idxKey) return;
    state.insightsPrefs.indexAlerts[idxKey] = e.target.checked;
    saveInsightsPreferences();
    showToast(e.target.checked ? `Alertas ativados para ${MKT_INDICATORS[state.mktIndicatorKey].label}` : `Alertas desativados para ${MKT_INDICATORS[state.mktIndicatorKey].label}`);
  });

  document.getElementById("btn-open-session-closing")?.addEventListener("click", () => {
    openMarketClosingModal(state.marketRegion);
  });

  document.getElementById("btn-back-from-index-detail")?.addEventListener("click", () => {
    renderMarketPanelView();
    switchActiveView("insights-market");
  });

  document.querySelectorAll("[data-idx-period]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.indexDetailPeriod = btn.getAttribute("data-idx-period");
      document.querySelectorAll("[data-idx-period]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-idx-period") === state.indexDetailPeriod);
      });
      renderIndexDetailView();
    });
  });

  document.getElementById("toggle-idx-single-notify")?.addEventListener("change", (e) => {
    const key = state.selectedIndexKey;
    state.insightsPrefs.indexAlerts[key] = e.target.checked;
    saveInsightsPreferences();
    showToast(e.target.checked ? `Alertas ativados para ${key}` : `Alertas desativados para ${key}`);
  });

  document.getElementById("btn-open-all-targets")?.addEventListener("click", () => {
    renderAllTargetsView();
    switchActiveView("insights-targets");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  document.getElementById("btn-back-from-targets")?.addEventListener("click", () => {
    switchActiveView("insights");
  });

  document.querySelectorAll("[data-target-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.targetFilter = btn.getAttribute("data-target-filter");
      document.querySelectorAll("[data-target-filter]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-target-filter") === state.targetFilter);
      });
      renderAllTargetsView();
    });
  });

  document.getElementById("btn-close-insights-modal")?.addEventListener("click", () => {
    document.getElementById("insights-report-modal")?.classList.add("hidden");
  });

  document.getElementById("insights-report-modal")?.addEventListener("click", (e) => {
    if (e.target.id === "insights-report-modal") {
      e.target.classList.add("hidden");
    }
  });

  const prefBindings = [
    ["toggle-ins-weekly-report", "weeklyReport", "Relatório toda segunda às 14h"],
    ["toggle-ins-market-close", "marketClose", "Fechamento do mercado"],
    ["toggle-ins-asset-variation", "assetVariation", "Variação dos ativos da carteira"],
    ["toggle-ins-dividends", "dividends", "Aviso de proventos pagos"],
    ["toggle-ins-asset-news", "assetNews", "Notícias dos ativos da carteira"],
    ["toggle-ins-buy-sell", "buyOrSell", "Alertas de preço alvo (Comprar/Vender)"]
  ];

  for (const [id, key, label] of prefBindings) {
    document.getElementById(id)?.addEventListener("change", async (e) => {
      state.insightsPrefs[key] = e.target.checked;
      saveInsightsPreferences();
      if (e.target.checked && "Notification" in window && Notification.permission === "default") {
        await requestMobilePushPermission();
      }
      showToast(`${label}: ${e.target.checked ? "ativado" : "desativado"}`);
    });
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "OPEN_INSIGHTS_FROM_PUSH") {
        switchActiveView("insights");
      }
    });
  }

  if (window.location.hash === "#insights") {
    setTimeout(() => switchActiveView("insights"), 150);
  }

  // Checagem periódica a cada 60s para disparar relatório de segunda 14h, fechamento, proventos e oscilações
  setInterval(() => {
    evaluateInsightsPushTriggers();
  }, 60000);
}


/* =====================================================================
   ENGINE DE EXPLICAÇÃO DE INDICADORES (BOTTOM SHEET NOS ÍCONES "!")
   ===================================================================== */
const INDICATOR_EXPLANATIONS = {
  cotacao: {
    title: "Cotação",
    description:
      "Preço atual de negociação de uma única ação ou cota do ativo na bolsa de valores. Oscila ao longo do pregão de acordo com a oferta e demanda dos investidores."
  },
  var12m: {
    title: "Variação (12 meses)",
    description:
      "Variação percentual acumulada no preço do ativo nos últimos 12 meses, refletindo sua valorização ou desvalorização no período."
  },
  pl: {
    title: "P/L (Preço sobre Lucro)",
    description:
      "Indica quanto o mercado está disposto a pagar pelos lucros da empresa. É calculado dividindo o preço atual da ação pelo Lucro por Ação (LPA) dos últimos 12 meses. Na teoria, representa em quantos anos o investidor recuperaria o capital investido apenas via lucros mantido o patamar atual."
  },
  dy: {
    title: "DY (Dividend Yield)",
    description:
      "Rendimento de dividendos nos últimos 12 meses. Representa o percentual de retorno pago em proventos (dividendos e JCP) em relação ao preço atual da cota ou ação."
  },
  pvp: {
    title: "P/VP (Preço sobre Valor Patrimonial)",
    description:
      "Compara o preço de mercado da ação ou cota com o seu Valor Patrimonial por Ação (VPA). Um P/VP abaixo de 1,00 indica que o ativo negocia com desconto frente ao patrimônio líquido contábil; acima de 1,00 indica ágio."
  },
  roe: {
    title: "ROE (Retorno sobre Patrimônio Líquido)",
    description:
      "Mede a capacidade da empresa de gerar lucro líquido a partir de seu próprio patrimônio líquido (capital dos acionistas). Quanto maior o ROE de forma consistente, mais eficiente é a gestão na alocação de capital."
  },
  marketCapB: {
    title: "Valor de Mercado",
    description:
      "Valor total estimado da companhia na bolsa, obtido multiplicando o preço atual da ação pelo número total de ações emitidas."
  },
  netMargin: {
    title: "Margem Líquida",
    description:
      "Percentual da receita líquida que efetivamente se converte em lucro líquido após descontar todos os custos, despesas operacionais, financeiras e impostos."
  },
  revenueB: {
    title: "Receita Líquida (12M)",
    description:
      "Total faturado pela empresa com a venda de produtos ou serviços nos últimos 12 meses, já deduzidos impostos sobre vendas, devoluções e abatimentos."
  },
  netProfitB: {
    title: "Lucro Líquido (12M)",
    description:
      "Resultado final positivo apurado pela empresa nos últimos 12 meses após o pagamento de todos os custos, despesas e tributos."
  },
  cashB: {
    title: "Caixa Disponível",
    description:
      "Soma de recursos em caixa, equivalentes de caixa e aplicações financeiras de liquidez imediata que a companhia possui para honrar compromissos ou investir."
  },
  grahamPrice: {
    title: "Preço Justo (Fórmula de Graham)",
    description:
      "Valor intrínseco estimado segundo a fórmula clássica de Benjamin Graham: √(22,5 × LPA × VPA), buscando ações negociadas com margem de segurança."
  },
  grahamUpside: {
    title: "Desconto Graham",
    description:
      "Potencial de valorização percentual entre a cotação atual e o Preço Justo calculado pela fórmula de Benjamin Graham."
  },
  bazinPrice: {
    title: "Preço Teto (Método Bazin 6%)",
    description:
      "Preço máximo sugerido por Décio Bazin para comprar uma ação garantindo um Dividend Yield mínimo de 6% ao ano, calculado dividindo o dividendo anual por 0,06."
  },
  bazinUpside: {
    title: "Margem Bazin",
    description:
      "Diferença percentual entre a cotação atual e o Preço Teto de Bazin. Valores positivos indicam que o ativo negocia abaixo do preço teto."
  },
  bhScore: {
    title: "Score Buy & Hold",
    description:
      "Pontuação proprietária de 0 a 100 que combina histórico de lucros consistentes, ROE, pagamento de dividendos, margem líquida e múltiplos de valuation."
  },
  profitGrowth5y: {
    title: "Crescimento do Lucro (5 anos)",
    description:
      "Taxa de crescimento anual composta (CAGR) do lucro líquido da companhia nos últimos 5 anos."
  },
  revGrowth5y: {
    title: "Crescimento da Receita (5 anos)",
    description:
      "Taxa de crescimento anual composta (CAGR) da receita líquida da companhia nos últimos 5 anos."
  },
  carteira_variacao: {
    title: "Variação da Carteira",
    description:
      "Valorização ou desvalorização dos ativos que você tem hoje, contada a partir da data e do preço de cada compra (preço médio). Ao lado, a Rentabilidade soma também o resultado das vendas e os proventos recebidos, sobre tudo o que já foi aplicado."
  }
};

function openIndicatorExplanationModal(infoKey) {
  const modal = document.getElementById("indicator-info-modal");
  const titleEl = document.getElementById("indicator-sheet-title");
  const descEl = document.getElementById("indicator-sheet-desc");
  const extraEl = document.getElementById("indicator-sheet-extra");
  if (!modal || !titleEl || !descEl || !extraEl) return;

  const entry = INDICATOR_EXPLANATIONS[infoKey];
  if (!entry) return;

  titleEl.textContent = entry.title;
  descEl.textContent = entry.description;

  const detailView = document.getElementById("view-asset-detail");
  const isDetailOpen = detailView && detailView.classList.contains("active") && state.selectedTickerDetail;
  if (isDetailOpen && infoKey !== "carteira_variacao") {
    const info = getAssetInfo(state.selectedTickerDetail);
    const live = state.liveQuotes[state.selectedTickerDetail] || { price: info.price, changePct: info.changePct };
    let currentReading = "";
    if (infoKey === "cotacao") currentReading = `Cotação atual de ${info.ticker}: ${fmtBRL(live.price)}`;
    else if (infoKey === "var12m") {
      const rr = realReturnsCache[info.ticker];
      const v = rr?.status === "ok" ? rr.data?.padrao?.["1A"] : info.returns?.["1A"];
      currentReading = typeof v === "number" ? `Variação em 12 meses de ${info.ticker}: ${fmtPlainPct(v)}` : `Variação em 12 meses de ${info.ticker}: sem histórico suficiente`;
    }
    else if (infoKey === "pl") currentReading = info.pl !== null ? `P/L atual de ${info.ticker}: ${info.pl.toFixed(2).replace(".", ",")}` : `${info.ticker} não utiliza múltiplo P/L.`;
    else if (infoKey === "dy") currentReading = `Dividend Yield (12M) de ${info.ticker}: ${info.dy.toFixed(2).replace(".", ",")}%`;
    else if (infoKey === "pvp") currentReading = info.pvp !== null ? `P/VP atual de ${info.ticker}: ${info.pvp.toFixed(2).replace(".", ",")}` : `${info.ticker} não utiliza múltiplo P/VP.`;
    else if (infoKey === "roe") currentReading = info.roe !== null ? `ROE atual de ${info.ticker}: ${info.roe.toFixed(2).replace(".", ",")}%` : `${info.ticker} não utiliza indicador ROE.`;

    if (currentReading) {
      extraEl.textContent = currentReading;
      extraEl.classList.remove("hidden");
    } else {
      extraEl.classList.add("hidden");
    }
  } else {
    extraEl.classList.add("hidden");
  }

  modal.classList.remove("hidden");
}

function initIndicatorExplanationListeners() {
  document.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-info-key]");
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      openIndicatorExplanationModal(trigger.getAttribute("data-info-key"));
    }
  });

  document.getElementById("btn-close-indicator-modal")?.addEventListener("click", () => {
    document.getElementById("indicator-info-modal")?.classList.add("hidden");
  });

  document.getElementById("indicator-info-modal")?.addEventListener("click", (e) => {
    if (e.target.id === "indicator-info-modal") {
      e.target.classList.add("hidden");
    }
  });
}

initIndicatorExplanationListeners();

bootApp();
