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

const CATEGORY_META = {
  "Ações": { label: "Ações", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>', order: 1 },
  "FIIs": { label: "FIIs", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"></rect><path d="M9 22v-4h6v4"></path><path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"></path></svg>', order: 2 },
  "Tesouro Direto": { label: "Tesouro Direto", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 22 7 12 2"></polygon><line x1="6" y1="7" x2="6" y2="18"></line><line x1="10" y1="7" x2="10" y2="18"></line><line x1="14" y1="7" x2="14" y2="18"></line><line x1="18" y1="7" x2="18" y2="18"></line><line x1="3" y1="21" x2="21" y2="21"></line></svg>', order: 3 },
  "ETFs": { label: "ETFs Nacionais", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>', order: 4 },
  "Stocks / Internacional": { label: "Stocks / Internacional", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>', order: 5 },
  "Criptomoedas": { label: "Criptomoedas", icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"></polygon><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>', order: 6 }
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
    ticker: "VIVT3", name: "Telefônica Brasil ON", type: "Ações", sector: "Telecomunicações",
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
  "Criptomoedas": 0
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
  agendaYear: 2026,
  agendaMonth: 10,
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
    targetSignalKeys: {}
  },
  charts: {}
};

const fmtBRL = (val) =>
  Number(val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const fmtCurrency = (val, curr = "BRL") => {
  if (curr === "USD") {
    return `US$ ${Number(val || 0).toFixed(2).replace(".", ",")}`;
  }
  return fmtBRL(val);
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

function getAssetInfo(ticker) {
  const t = (ticker || "").toUpperCase();
  const found = ASSET_CATALOG.find((a) => a.ticker === t);
  if (found) return found;
  return {
    ticker: t,
    name: t,
    type: "Ações",
    price: 10.0,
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
    const res = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${seriesCode}/dados/ultimos/1?formato=json`);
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

async function fetchHistoricalClosePrice(tickerRaw, dateStr) {
  const ticker = (tickerRaw || "").trim().toUpperCase();
  if (!ticker || !dateStr) return null;

  if (ticker.startsWith("IPCA") || ticker.startsWith("SELIC") || ticker.startsWith("PREFIXADO")) {
    const found = ASSET_CATALOG.find((a) => a.ticker === ticker);
    return found ? { price: found.price, source: "Referência" } : null;
  }

  try {
    const url = `https://brapi.dev/api/quote/${encodeURIComponent(ticker)}?range=3mo&interval=1d`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const result = data?.results?.[0];
      const hist = result?.historicalDataPrice;
      if (Array.isArray(hist) && hist.length > 0) {
        const targetTs = Math.floor(new Date(`${dateStr}T23:59:59`).getTime() / 1000);
        const sorted = [...hist]
          .filter((item) => typeof item.close === "number" && item.close > 0)
          .sort((a, b) => a.date - b.date);

        let chosen = null;
        for (const bar of sorted) {
          if (bar.date <= targetTs) {
            chosen = bar;
          } else {
            break;
          }
        }
        if (!chosen && sorted.length > 0) {
          chosen = sorted[sorted.length - 1];
        }
        if (chosen) {
          return { price: Number(chosen.close.toFixed(2)), source: "Fechamento B3" };
        }
      }
      if (typeof result?.regularMarketPrice === "number") {
        return { price: Number(result.regularMarketPrice.toFixed(2)), source: "Cotação atual" };
      }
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
    const isB3Exchange = ["Ações", "FIIs", "ETFs"].includes(assetType);
    const fee = isB3Exchange && gross > 0 ? Number((gross * B3_STANDARD_FEE_RATE).toFixed(2)) : 0;
    costsInput.value = fee.toFixed(2);
  }

  const costs = parseFloat(costsInput.value) || 0;
  const total = state.operationType === "compra" ? gross + costs : Math.max(0, gross - costs);
  document.getElementById("modal-total-value").textContent = fmtBRL(total);
}

async function handleTickerOrDateChange() {
  const ticker = document.getElementById("asset-ticker").value.trim().toUpperCase();
  const dateStr = document.getElementById("asset-date").value;
  const badge = document.getElementById("historical-price-badge");

  if (!ticker || ticker.length < 3 || !dateStr) return;

  badge.textContent = "Buscando...";
  badge.classList.remove("hidden");

  const result = await fetchHistoricalClosePrice(ticker, dateStr);
  if (result && result.price > 0) {
    document.getElementById("asset-price").value = result.price.toFixed(2);
    badge.textContent = result.source;
    recalculateModalTotals(true);
  } else {
    badge.classList.add("hidden");
  }
}

function getConsolidatedPositions() {
  const map = {};
  for (const tx of state.transactions) {
    const t = tx.ticker.toUpperCase();
    if (!map[t]) {
      map[t] = {
        ticker: t,
        type: tx.type || getAssetInfo(t).type,
        qty: 0,
        totalCost: 0
      };
    }
    const q = Number(tx.qty) || 0;
    const p = Number(tx.price) || 0;
    const c = Number(tx.costs) || 0;

    if (tx.op === "venda") {
      if (map[t].qty > 0) {
        const avg = map[t].totalCost / map[t].qty;
        map[t].qty = Math.max(0, map[t].qty - q);
        map[t].totalCost = Math.max(0, map[t].totalCost - avg * q);
      }
    } else {
      map[t].qty += q;
      map[t].totalCost += q * p + c;
    }
  }

  return Object.values(map).filter((pos) => pos.qty > 0.00001);
}

function getEnrichedPositions() {
  const positions = getConsolidatedPositions();
  return positions.map((pos) => {
    const avgPrice = pos.totalCost / pos.qty;
    const info = getAssetInfo(pos.ticker);
    const live = state.liveQuotes[pos.ticker] || {
      price: info.price || avgPrice,
      changePct: info.changePct || 0
    };

    const currentTotal = pos.qty * live.price;
    const profit = currentTotal - pos.totalCost;
    const profitPct = pos.totalCost > 0 ? (profit / pos.totalCost) * 100 : 0;
    const dy = info.dy || 0;
    const estDividend = currentTotal * (dy / 100);

    return {
      ...pos,
      info,
      avgPrice,
      live,
      currentTotal,
      profit,
      profitPct,
      dy,
      estDividend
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
    const info = getAssetInfo(pos.ticker);
    const live = state.liveQuotes[pos.ticker] || {
      price: info.price || pos.totalCost / pos.qty,
      changePct: info.changePct || 0
    };

    items.push({
      symbol: pos.ticker,
      priceText: fmtBRL(live.price),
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

async function refreshLiveQuotes(showFeedback = false) {
  const btn = document.getElementById("btn-refresh-quotes");
  if (btn) btn.classList.add("spinning");

  await fetchMacroRates();

  try {
    const usdRes = await fetch("https://economia.awesomeapi.com.br/last/USD-BRL");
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

  const positions = getConsolidatedPositions();
  const tickers = positions
    .map((p) => p.ticker)
    .filter((t) => !t.startsWith("IPCA") && !t.startsWith("SELIC"));

  if (tickers.length > 0) {
    try {
      const url = `https://brapi.dev/api/quote/${encodeURIComponent(tickers.join(","))}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        for (const r of data?.results || []) {
          if (r.symbol && typeof r.regularMarketPrice === "number") {
            state.liveQuotes[r.symbol.toUpperCase()] = {
              price: r.regularMarketPrice,
              changePct: typeof r.regularMarketChangePercent === "number" ? r.regularMarketChangePercent : 0
            };
          }
        }
      }
    } catch (e) {
      console.warn("Erro ao atualizar cotações na brapi:", e);
    }
  }

  await fetchMarketIndicesData();
  renderAll();
  renderInsightsHub();
  evaluateInsightsPushTriggers();
  if (btn) btn.classList.remove("spinning");
  if (showFeedback) showToast("Cotações e taxas atualizadas!");
}

function getStorageKey(suffix) {
  const uid = state.user?.uid || "guest";
  return `investe_${uid}_${suffix}`;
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

          localStorage.setItem(getStorageKey("profile"), JSON.stringify(state.profile));
          localStorage.setItem(getStorageKey("portfolios"), JSON.stringify(state.portfolios));
          localStorage.setItem(getStorageKey("goals"), JSON.stringify(state.allocationGoals));
          localStorage.setItem(getStorageKey("favs"), JSON.stringify(state.favorites));
          localStorage.setItem(getStorageKey("active_pid"), state.activePortfolioId);

          if (!state.portfolios.some((p) => p.id === state.activePortfolioId)) {
            state.activePortfolioId = state.portfolios[0].id;
            subscribePortfolioTransactions();
          }

          syncProfileUI();
          renderAll();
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
        const savedProfile = localStorage.getItem(getStorageKey("profile"));
        if (savedProfile) {
          const p = JSON.parse(savedProfile);
          state.profile = { ...state.profile, ...p, prefs: { ...state.profile.prefs, ...(p.prefs || {}) } };
        }
        const savedPortfolios = localStorage.getItem(getStorageKey("portfolios"));
        if (savedPortfolios) state.portfolios = JSON.parse(savedPortfolios);
        const savedGoals = localStorage.getItem(getStorageKey("goals"));
        if (savedGoals) state.allocationGoals = { ...DEFAULT_GOALS, ...JSON.parse(savedGoals) };
        const savedFavs = localStorage.getItem(getStorageKey("favs"));
        if (savedFavs) state.favorites = JSON.parse(savedFavs);
        syncProfileUI();
        renderAll();
      }
    );

    syncProfileUI();
    subscribePortfolioTransactions();
  } else {
    const savedProfile = localStorage.getItem(getStorageKey("profile"));
    if (savedProfile) {
      const p = JSON.parse(savedProfile);
      state.profile = { ...state.profile, ...p, prefs: { ...state.profile.prefs, ...(p.prefs || {}) } };
    }
    const savedPortfolios = localStorage.getItem(getStorageKey("portfolios"));
    if (savedPortfolios) state.portfolios = JSON.parse(savedPortfolios);
    const savedGoals = localStorage.getItem(getStorageKey("goals"));
    if (savedGoals) state.allocationGoals = { ...DEFAULT_GOALS, ...JSON.parse(savedGoals) };
    const savedFavs = localStorage.getItem(getStorageKey("favs"));
    if (savedFavs) state.favorites = JSON.parse(savedFavs);

    if (!state.portfolios.some((p) => p.id === state.activePortfolioId)) {
      state.activePortfolioId = state.portfolios[0].id;
    }

    syncProfileUI();
    await loadPortfolioTransactions();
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
  localStorage.setItem(getStorageKey("profile"), JSON.stringify(state.profile));
  if (firebaseReady && db && state.user?.uid) {
    try {
      await setDoc(doc(db, "users", state.user.uid), { profile: state.profile, updatedAt: serverTimestamp() }, { merge: true });
    } catch (e) {
      console.error("Erro ao salvar perfil no Firestore:", e);
      showToast("Perfil salvo só localmente (erro Firebase: " + (e.code || "permissão") + ")");
    }
  }
  syncProfileUI();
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
      state.transactions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      localStorage.setItem(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
      renderAll();
    },
    (err) => {
      console.error("Erro ao sincronizar lançamentos:", err);
      showToast("Erro ao ler nuvem (" + (err.code || "permissão") + "). Mostrando dados locais.");
      const raw = localStorage.getItem(getStorageKey(`tx_${pid}`));
      state.transactions = raw ? JSON.parse(raw) : [];
      renderAll();
    }
  );
}

async function loadPortfolioTransactions() {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  if (!uid || !pid) return;

  if (firebaseReady && db) {
    subscribePortfolioTransactions();
    return;
  }

  const raw = localStorage.getItem(getStorageKey(`tx_${pid}`));
  state.transactions = raw ? JSON.parse(raw) : [];
}

async function saveTransaction(tx) {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;

  if (firebaseReady && db && uid) {
    try {
      const colRef = collection(db, "users", uid, "portfolios", pid, "transactions");
      await addDoc(colRef, { ...tx, createdAt: serverTimestamp() });
      return;
    } catch (e) {
      console.error("Erro ao gravar lançamento no Firestore:", e);
      showToast("Aviso: salvo só neste aparelho (erro Firebase: " + (e.code || "permissão") + ")");
    }
  }

  const localTx = { id: `tx_${Date.now()}`, ...tx };
  state.transactions.push(localTx);
  localStorage.setItem(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
}

async function deleteTransactionById(txId) {
  const uid = state.user?.uid;
  const pid = state.activePortfolioId;
  state.transactions = state.transactions.filter((t) => t.id !== txId);
  localStorage.setItem(getStorageKey(`tx_${pid}`), JSON.stringify(state.transactions));
  renderAll();

  if (firebaseReady && db && uid) {
    try {
      await deleteDoc(doc(db, "users", uid, "portfolios", pid, "transactions", txId));
      showToast("Lançamento removido");
    } catch (e) {
      console.error("Erro ao excluir lançamento no Firestore:", e);
      showToast("Erro ao excluir na nuvem: " + (e.code || "permissão"));
    }
  } else {
    showToast("Lançamento removido");
  }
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
    "insights-targets",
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
  if (viewId === "dividend-agenda") navTarget = state.agendaReturnView === "menu" ? "menu" : "home";
  if (viewId === "ranking-detail") navTarget = "rankings";
  if (["insights", "insights-market", "insights-index-detail", "insights-targets"].includes(viewId)) {
    navTarget = "insights";
  }
  if (viewId === "asset-detail") {
    if (state.detailReturnView === "dividend-agenda") navTarget = "home";
    else if (state.detailReturnView === "ranking-detail") navTarget = "rankings";
    else if (state.detailReturnView === "insights" || state.detailReturnView === "insights-targets") navTarget = "insights";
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

  document.querySelectorAll("[data-view]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-view") === navTarget);
  });

  if (viewId === "insights") {
    renderInsightsHub();
  }
}

/* AGENDA DE DIVIDENDOS */
function openDividendAgendaView(category = "Ações", returnTo = "home") {
  state.agendaCategory = category;
  state.agendaReturnView = returnTo;
  state.agendaDateType = "datacom";
  state.agendaYear = 2026;
  state.agendaMonth = 10;
  state.agendaSearchQuery = "";
  const searchInput = document.getElementById("agenda-search-input");
  if (searchInput) searchInput.value = "";
  document.getElementById("agenda-search-box")?.classList.add("hidden");

  renderDividendAgendaView();
  switchActiveView("dividend-agenda");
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

  const events = DIVIDEND_AGENDA_EVENTS.filter((ev) => {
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
        <div class="agenda-event-row" data-agenda-ticker="${ev.ticker}">
          <div class="agenda-col-asset">
            <span class="asset-logo-badge" style="background:${info.color}">${info.badge}</span>
            <span class="agenda-ticker-label">${ev.ticker}</span>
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
            <span class="agenda-sub-lbl">${ev.kind}</span>
            <span class="agenda-amount-val">${fmtCurrency(ev.amount, ev.currency)}</span>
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
      const live = state.liveQuotes[ticker] || { price: info.price, changePct: info.changePct };
      return `
        <div class="position-row" style="cursor:pointer;" data-fav-open="${ticker}">
          <div class="asset-cell-ticker">
            <span class="asset-logo-badge" style="background:${info.color}">${info.badge}</span>
            <div class="pos-left">
              <strong>${ticker}</strong>
              <span>${info.name} • ${info.type}</span>
            </div>
          </div>
          <div class="pos-right">
            <strong>${fmtBRL(live.price)}</strong>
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
    "porcentagem": "Porcentagem"
  };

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
    .map((p) => `<option value="${p.id}" ${p.id === state.activePortfolioId ? "selected" : ""}>${p.name}</option>`)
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
          <div class="pos-left"><strong>${p.name}</strong><span>${p.id === state.activePortfolioId ? "Ativa agora" : "Carteira secundária"}</span></div>
          <button class="btn-dark-xs" onclick="window.__selectPortfolio('${p.id}')">Abrir</button>
        </div>`
      )
      .join("");
  }
}

window.__selectPortfolio = async (pid) => {
  state.activePortfolioId = pid;
  localStorage.setItem(getStorageKey("active_pid"), pid);
  if (firebaseReady && db && state.user?.uid) {
    setDoc(doc(db, "users", state.user.uid), { activePortfolioId: pid, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
  }
  await loadPortfolioTransactions();
  await refreshLiveQuotes(false);
};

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
        weightedDailyChange: 0
      };
    }
    grouped[cat].items.push(pos);
    grouped[cat].totalCost += pos.totalCost;
    grouped[cat].totalCurrent += pos.currentTotal;
    grouped[cat].weightedDailyChange += pos.currentTotal * (pos.live.changePct || 0);
  }

  const categories = Object.values(grouped).sort(
    (a, b) => (CATEGORY_META[a.type]?.order || 99) - (CATEGORY_META[b.type]?.order || 99)
  );

  container.innerHTML = categories
    .map((g) => {
      const meta = CATEGORY_META[g.type] || { label: g.type, icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>' };
      const rentPct = g.totalCost > 0 ? ((g.totalCurrent - g.totalCost) / g.totalCost) * 100 : 0;
      const dayVarPct = g.totalCurrent > 0 ? g.weightedDailyChange / g.totalCurrent : 0;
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
      <div class="asset-table-row" data-open-detail="${pos.ticker}">
        <div class="asset-cell-ticker">
          <span class="asset-logo-badge" style="background:${pos.info.color}">${pos.info.badge}</span>
          <span class="asset-ticker-text">${pos.ticker}</span>
        </div>
        <div class="asset-cell-qty">${pos.qty}</div>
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

function renderAssetDetailView() {
  const ticker = state.selectedTickerDetail;
  if (!ticker) return;

  const info = getAssetInfo(ticker);
  const live = state.liveQuotes[ticker] || { price: info.price, changePct: info.changePct };
  const enriched = getEnrichedPositions().find((p) => p.ticker === ticker);

  const logoEl = document.getElementById("detail-asset-logo");
  logoEl.textContent = info.badge;
  logoEl.style.background = info.color;

  document.getElementById("detail-ticker").textContent = ticker;
  document.getElementById("detail-company-name").textContent = info.name;

  const favBtn = document.getElementById("btn-fav-asset");
  const isFav = state.favorites.includes(ticker);
  favBtn.innerHTML = isFav ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>';
  favBtn.classList.toggle("active", isFav);

  const var12m = info.returns?.["1A"] ?? live.changePct ?? 0;
  document.getElementById("det-cotacao").textContent = fmtBRL(live.price);

  const var12mEl = document.getElementById("det-var-12m");
  var12mEl.textContent = `${fmtPlainPct(var12m)} ${var12m >= 0 ? "▲" : "▼"}`;
  var12mEl.className = `var-pill-badge ${var12m >= 0 ? "up" : "down"}`;

  document.getElementById("det-pl").textContent = info.pl !== null ? info.pl.toFixed(2).replace(".", ",") : "—";
  document.getElementById("det-dy").textContent = `${info.dy.toFixed(2).replace(".", ",")}%`;
  document.getElementById("det-pvp").textContent = info.pvp !== null ? info.pvp.toFixed(2).replace(".", ",") : "—";
  document.getElementById("det-roe").textContent = info.roe !== null ? `${info.roe.toFixed(2).replace(".", ",")}%` : "—";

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
    const rawRet = info.returns?.[pKey] ?? 0;
    let displayRet = rawRet;
    if (state.detailRealReturn) {
      const yrs = periodYears[pKey];
      const inflationFactor = Math.pow(1 + ipcaAnnual / 100, yrs);
      displayRet = (((1 + rawRet / 100) / inflationFactor) - 1) * 100;
    }
    const el = document.getElementById(elId);
    if (el) {
      el.textContent = fmtPlainPct(displayRet);
      el.className = `ret-val ${displayRet >= 0 ? "up" : "down"}`;
    }
  });

  const periodLabels = {
    "7D": "7 dias",
    "30D": "30 dias",
    "6M": "6 meses",
    "1A": "1 ano",
    "5A": "5 anos",
    "10A": "10 anos"
  };
  const periodPctMap = {
    "7D": (info.returns?.["1M"] || 0) * 0.25,
    "30D": info.returns?.["1M"] || 0,
    "6M": ((info.returns?.["3M"] || 0) + (info.returns?.["1A"] || 0)) / 2,
    "1A": info.returns?.["1A"] || 0,
    "5A": info.returns?.["5A"] || 0,
    "10A": info.returns?.["10A"] || 0
  };
  const selPct = periodPctMap[state.detailPeriod] || 0;
  const final100 = 100 * (1 + selPct / 100);
  document.getElementById("sim-100-text").textContent =
    `Se você tivesse investido R$ 100,00 há ${periodLabels[state.detailPeriod]}, hoje você teria: ${fmtBRL(final100)}`;

  renderAssetHistoryChart(ticker, live.price, selPct);

  const posCard = document.getElementById("detail-my-position-card");
  if (posCard) {
    if (!enriched) {
      posCard.innerHTML = `<p class="empty-state">Você ainda não possui posição ativa de ${ticker} nesta carteira.</p>`;
    } else {
      const varCls = enriched.profit >= 0 ? "var-up" : "var-down";
      posCard.innerHTML = `
        <h3 class="section-subtitle">Sua Posição em ${ticker}</h3>
        <div class="position-row"><div class="pos-left"><span>Quantidade</span></div><div class="pos-right"><span>${enriched.qty} cotas</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Preço Médio</span></div><div class="pos-right"><span>${fmtBRL(enriched.avgPrice)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Valor Aplicado</span></div><div class="pos-right"><span class="sensitive-val">${fmtBRL(enriched.totalCost)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Saldo Atual</span></div><div class="pos-right"><span class="sensitive-val">${fmtBRL(enriched.currentTotal)}</span></div></div>
        <div class="position-row"><div class="pos-left"><span>Resultado</span></div><div class="pos-right"><span class="${varCls}">${fmtBRL(enriched.profit)} (${fmtPct(enriched.profitPct)})</span></div></div>
      `;
    }
  }

  const provCard = document.getElementById("detail-asset-proventos-card");
  if (provCard) {
    const qty = enriched?.qty || 1;
    const annualPerShare = live.price * ((info.dy || 0) / 100);
    const upcomingEvents = DIVIDEND_AGENDA_EVENTS.filter((e) => e.ticker === ticker);
    const upcomingHtml =
      upcomingEvents.length > 0
        ? upcomingEvents
            .map(
              (ev) => `
              <div class="position-row">
                <div class="pos-left">
                  <span>${ev.kind} • Data Com ${fmtShortDateBR(ev.dataCom)}</span>
                  <span>Pagamento em ${fmtShortDateBR(ev.dataPgto)}</span>
                </div>
                <div class="pos-right">
                  <span class="var-up">${fmtCurrency(ev.amount, ev.currency)} / cota</span>
                </div>
              </div>`
            )
            .join("")
        : "";

    provCard.innerHTML = `
      <h3 class="section-subtitle">Proventos • ${ticker}</h3>
      <div class="position-row"><div class="pos-left"><span>Dividend Yield (12M)</span></div><div class="pos-right"><span>${info.dy.toFixed(2).replace(".", ",")}%</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Provento estimado / cota (12M)</span></div><div class="pos-right"><span>${fmtBRL(annualPerShare)}</span></div></div>
      <div class="position-row"><div class="pos-left"><span>Projeção anual na sua posição</span></div><div class="pos-right"><span class="var-up sensitive-val">${fmtBRL(annualPerShare * qty)}</span></div></div>
      ${upcomingHtml}
    `;
  }
}

function renderAssetHistoryChart(ticker, currentPrice, periodPct) {
  const ctx = document.getElementById("chart-asset-history");
  if (!ctx || !window.Chart) return;
  if (state.charts.assetHist) state.charts.assetHist.destroy();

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

function computePortfolioPurchaseMetrics(enrichedPositions, totalCurrent, totalInvested, annualDividendsEst) {
  const now = new Date();
  const todayISO = now.toISOString().slice(0, 10);

  // Ordenar transações cronologicamente por data de compra/venda
  const buyTxs = state.transactions
    .filter((tx) => tx.op !== "venda" && tx.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const allSortedTxs = [...state.transactions]
    .filter((tx) => tx.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  // Identificar data exata da primeira compra (e mês de início)
  const firstPurchaseDate = buyTxs.length > 0 ? buyTxs[0].date : null;
  const firstPurchaseMonthYm = firstPurchaseDate ? firstPurchaseDate.slice(0, 7) : null;

  // Calcular meses decorridos desde o mês da primeira compra (entre 1 e 12 meses)
  let monthsSinceFirstBuy = 0;
  let windowEndLabel = "";
  let firstBuyDateBR = "";

  if (firstPurchaseDate) {
    const [fy, fm, fd] = firstPurchaseDate.split("-").map(Number);
    firstBuyDateBR = `${String(fd).padStart(2, "0")}/${String(fm).padStart(2, "0")}/${fy}`;
    const diffMonths = (now.getFullYear() - fy) * 12 + (now.getMonth() + 1 - fm) + 1;
    monthsSinceFirstBuy = Math.min(12, Math.max(1, diffMonths));

    // Data limite de 12 meses a partir do mês de compra
    const endMonthDate = new Date(fy, (fm - 1) + 11, 1);
    const endM = String(endMonthDate.getMonth() + 1).padStart(2, "0");
    const endY = endMonthDate.getFullYear();
    windowEndLabel = `${String(fm).padStart(2, "0")}/${fy} → ${endM}/${endY}`;
  }

  // Calcular proventos recebidos e provisionados nos 12 meses a partir do mês da compra de cada ativo
  let receivedDividends12mFromBuy = 0;
  let projectedDividends12mFromBuy = 0;
  const assetMonthlyProventos = {};

  // Data da primeira compra por ticker
  const firstBuyByTicker = {};
  for (const tx of buyTxs) {
    const t = tx.ticker.toUpperCase();
    if (!firstBuyByTicker[t] || tx.date < firstBuyByTicker[t]) {
      firstBuyByTicker[t] = tx.date;
    }
  }

  for (const pos of enrichedPositions) {
    const tickerFirstBuy = firstBuyByTicker[pos.ticker] || firstPurchaseDate || todayISO;
    const [by, bm] = tickerFirstBuy.split("-").map(Number);
    const buyMonthStartISO = `${by}-${String(bm).padStart(2, "0")}-01`;
    const end12mDate = new Date(by, (bm - 1) + 12, 0);
    const end12mISO = end12mDate.toISOString().slice(0, 10);

    // Eventos reais da agenda dentro da janela de 12 meses a partir do mês de compra (respeitando Data Com >= compra)
    const matchingEvents = DIVIDEND_AGENDA_EVENTS.filter((ev) => {
      if (ev.ticker !== pos.ticker) return false;
      const eligibleByDataCom = ev.dataCom ? ev.dataCom >= tickerFirstBuy : ev.dataPgto >= buyMonthStartISO;
      return eligibleByDataCom && ev.dataPgto >= buyMonthStartISO && ev.dataPgto <= end12mISO;
    });

    let tickerAgendaSumBRL = 0;
    let tickerReceivedBRL = 0;

    for (const ev of matchingEvents) {
      const fx = ev.currency === "USD" ? (state.dollar.price || 5.56) : 1;
      // Quantidade detida na Data Com do provento
      let qtyAtDataCom = 0;
      for (const tx of allSortedTxs) {
        if (tx.ticker.toUpperCase() === pos.ticker && tx.date <= (ev.dataCom || ev.dataPgto)) {
          qtyAtDataCom += tx.op === "venda" ? -(Number(tx.qty) || 0) : (Number(tx.qty) || 0);
        }
      }
      qtyAtDataCom = Math.max(0, qtyAtDataCom);
      if (qtyAtDataCom <= 0) continue;

      const eventTotalBRL = qtyAtDataCom * ev.amount * fx;
      tickerAgendaSumBRL += eventTotalBRL;
      if (ev.dataPgto <= todayISO) {
        tickerReceivedBRL += eventTotalBRL;
      }
    }

    // Estimativa proporcional de 12 meses a partir do mês da compra usando DY anual do ativo
    const tickerAnnualEst = pos.estDividend || 0;
    const ticker12mFromBuy = Math.max(tickerAgendaSumBRL, tickerAnnualEst);

    receivedDividends12mFromBuy += tickerReceivedBRL;
    projectedDividends12mFromBuy += ticker12mFromBuy;
    assetMonthlyProventos[pos.ticker] = {
      firstBuyDate: tickerFirstBuy,
      firstBuyMonthLabel: `${String(bm).padStart(2, "0")}/${by}`,
      receivedBRL: tickerReceivedBRL,
      total12mBRL: ticker12mFromBuy
    };
  }

  // Ganho de capital = Valorização das cotas (Patrimônio Atual - Valor Investido)
  const capitalGain = totalCurrent - totalInvested;
  // Lucro total = Ganho de capital + Proventos recebidos desde a compra
  const totalProfitWithDividends = capitalGain + receivedDividends12mFromBuy;

  // Variação % e Rentabilidade % a partir do dia da compra
  const variationPctSinceBuy = totalInvested > 0 ? (capitalGain / totalInvested) * 100 : 0;
  const totalReturnPctSinceBuy = totalInvested > 0 ? (totalProfitWithDividends / totalInvested) * 100 : 0;

  // Dias corridos desde o dia da compra para referência
  let daysSinceFirstBuy = 0;
  if (firstPurchaseDate) {
    const startDt = new Date(`${firstPurchaseDate}T00:00:00`);
    daysSinceFirstBuy = Math.max(1, Math.floor((now - startDt) / 86400000));
  }

  return {
    firstPurchaseDate,
    firstPurchaseMonthYm,
    firstBuyDateBR,
    windowEndLabel,
    monthsSinceFirstBuy,
    daysSinceFirstBuy,
    receivedDividends12mFromBuy,
    projectedDividends12mFromBuy,
    capitalGain,
    totalProfitWithDividends,
    variationPctSinceBuy,
    totalReturnPctSinceBuy,
    assetMonthlyProventos
  };
}

function renderSummaryAndPositions() {
  const enriched = getEnrichedPositions();
  let totalInvested = 0;
  let totalCurrent = 0;
  let annualDividendsEst = 0;

  for (const pos of enriched) {
    totalInvested += pos.totalCost;
    totalCurrent += pos.currentTotal;
    annualDividendsEst += pos.estDividend;
  }

  const metrics = computePortfolioPurchaseMetrics(enriched, totalCurrent, totalInvested, annualDividendsEst);
  const totalProfit = metrics.capitalGain;
  const totalVarPct = metrics.variationPctSinceBuy;

  document.getElementById("home-assets-count").textContent = `${enriched.length} ${enriched.length === 1 ? "ativo" : "ativos"}`;
  document.getElementById("home-total-value").textContent = fmtBRL(totalCurrent);
  const homeVarEl = document.getElementById("home-variation");
  homeVarEl.textContent = `${totalVarPct.toFixed(2).replace(".", ",")}% ${totalVarPct >= 0 ? "↗" : "↘"}`;
  homeVarEl.className = totalVarPct >= 0 ? "var-up" : "var-down";

  const fmtSignedBRL = (v) => {
    const num = Number(v || 0);
    if (Math.abs(num) < 0.005) return "R$ 0,00";
    return `${num > 0 ? "+ " : "- "}${fmtBRL(Math.abs(num))}`;
  };

  // Slide 1: Patrimônio total + Valor investido + crescimento/queda desde o dia da compra
  document.getElementById("kpi-patrimonio").textContent = fmtBRL(totalCurrent);
  document.getElementById("kpi-aplicado").textContent = fmtBRL(totalInvested);
  const patPillEl = document.getElementById("kpi-patrimonio-pill");
  if (patPillEl) {
    patPillEl.textContent = `${fmtPct(totalVarPct)} ${totalVarPct >= 0 ? "▲" : "▼"}`;
    patPillEl.className = `dark-var-pill ${totalVarPct >= 0 ? "up" : "down"}`;
  }
  const patSinceEl = document.getElementById("kpi-patrimonio-since");
  if (patSinceEl) {
    patSinceEl.textContent = metrics.firstBuyDateBR
      ? `Desde a compra em ${metrics.firstBuyDateBR} (${metrics.daysSinceFirstBuy}d)`
      : "Aguardando primeira compra";
  }

  // Slide 2: Lucro total + Ganho de Capital + Dividendos recebidos
  const lucroEl = document.getElementById("kpi-lucro");
  if (lucroEl) {
    lucroEl.textContent = fmtSignedBRL(metrics.totalProfitWithDividends);
    lucroEl.className = `dark-kpi-big sensitive-val ${metrics.totalProfitWithDividends >= 0 ? "green" : "red"}`;
  }
  const ganhoCapEl = document.getElementById("kpi-ganho-capital");
  if (ganhoCapEl) {
    ganhoCapEl.textContent = fmtSignedBRL(metrics.capitalGain);
    ganhoCapEl.style.color = metrics.capitalGain >= 0 ? "#ffffff" : "#ef4444";
  }
  const divRecEl = document.getElementById("kpi-dividendos-recebidos");
  if (divRecEl) {
    divRecEl.textContent = fmtBRL(metrics.receivedDividends12mFromBuy);
  }

  // Slide 3: Proventos (12 meses a partir do mês da compra) + Total
  const prov12mEl = document.getElementById("kpi-proventos-12m");
  if (prov12mEl) {
    prov12mEl.textContent = fmtBRL(metrics.projectedDividends12mFromBuy);
  }
  const provTotEl = document.getElementById("kpi-proventos-total");
  if (provTotEl) {
    provTotEl.textContent = fmtBRL(metrics.receivedDividends12mFromBuy);
  }
  const provMedEl = document.getElementById("kpi-proventos-media");
  if (provMedEl) {
    provMedEl.textContent = fmtBRL(metrics.projectedDividends12mFromBuy / 12);
  }
  const provWindowEl = document.getElementById("kpi-proventos-window");
  if (provWindowEl) {
    provWindowEl.textContent = metrics.windowEndLabel
      ? `Janela 12M desde a compra: ${metrics.windowEndLabel}`
      : "Janela 12M calculada a partir do mês de compra";
  }

  // Slide 4: Variação + Rentabilidade (a partir do dia da compra)
  const varEl = document.getElementById("kpi-variacao");
  if (varEl) {
    varEl.textContent = `${fmtPct(totalVarPct)}`;
    varEl.style.color = totalVarPct >= 0 ? "#ffffff" : "#ef4444";
  }
  const varBrlEl = document.getElementById("kpi-variacao-brl");
  if (varBrlEl) {
    varBrlEl.textContent = fmtSignedBRL(metrics.capitalGain);
  }
  const rentEl = document.getElementById("kpi-rentabilidade");
  if (rentEl) {
    const rentPct = metrics.totalReturnPctSinceBuy;
    rentEl.textContent = `${fmtPct(rentPct)} ${rentPct >= 0 ? "↗" : "↘"}`;
    rentEl.className = `dark-kpi-big ${rentPct >= 0 ? "green" : "red"}`;
  }
  const rentSinceEl = document.getElementById("kpi-rentabilidade-since");
  if (rentSinceEl) {
    rentSinceEl.textContent = metrics.firstBuyDateBR
      ? `Desde ${metrics.firstBuyDateBR}`
      : "Cotas + Proventos";
  }

  renderCategoryCards(enriched, totalCurrent);

  const totalProvEl = document.getElementById("total-proventos");
  if (totalProvEl) {
    totalProvEl.textContent = metrics.windowEndLabel
      ? `${fmtBRL(metrics.projectedDividends12mFromBuy)} (${metrics.windowEndLabel})`
      : `${fmtBRL(metrics.projectedDividends12mFromBuy)} / 12M`;
  }
  const provListEl = document.getElementById("proventos-list");
  if (provListEl) {
    const dividendPayers = enriched.filter((p) => (metrics.assetMonthlyProventos[p.ticker]?.total12mBRL || p.estDividend) > 0);
    provListEl.innerHTML =
      dividendPayers.length > 0
        ? dividendPayers
            .map((p) => {
              const pInfo = metrics.assetMonthlyProventos[p.ticker] || {
                firstBuyMonthLabel: "--/----",
                receivedBRL: 0,
                total12mBRL: p.estDividend
              };
              return `
              <div class="position-row">
                <div class="pos-left">
                  <strong>${p.ticker}</strong>
                  <span>Compra: ${pInfo.firstBuyMonthLabel} • DY ${p.dy.toFixed(1).replace(".", ",")}% a.a.</span>
                </div>
                <div class="pos-right">
                  <strong class="sensitive-val">${fmtBRL(pInfo.total12mBRL)} / 12M</strong>
                  <span class="var-up">Pago: ${fmtBRL(pInfo.receivedBRL)} • ~${fmtBRL(pInfo.total12mBRL / 12)}/mês</span>
                </div>
              </div>`;
            })
            .join("")
        : `<p class="empty-state">Nenhum provento estimado para os ativos atuais.</p>`;
  }

  const analiseEl = document.getElementById("analise-content");
  if (analiseEl) {
    if (enriched.length === 0) {
      analiseEl.innerHTML = `<p class="empty-state">Adicione ativos na carteira para visualizar a análise de risco, concentração e setores.</p>`;
    } else {
      const sortedByVal = [...enriched].sort((a, b) => b.currentTotal - a.currentTotal);
      const topAsset = sortedByVal[0];
      const topWeight = totalCurrent > 0 ? (topAsset.currentTotal / totalCurrent) * 100 : 0;
      const portfolioDy = totalCurrent > 0 ? (metrics.projectedDividends12mFromBuy / totalCurrent) * 100 : 0;
      const realYieldVsIpca = state.macro.cdi - state.macro.ipca;

      analiseEl.innerHTML = `
        <div class="insight-card-item">
          <h4>Maior posição: ${topAsset.ticker} (${topWeight.toFixed(1).replace(".", ",")}%)</h4>
          <p>${topWeight > 35 ? "Atenção: concentração acima de 35% em um único ativo." : "Boa distribuição de peso entre os ativos da carteira."}</p>
        </div>
        <div class="insight-card-item">
          <h4>Proventos 12M a partir da compra: ${portfolioDy.toFixed(2).replace(".", ",")}% a.a.</h4>
          <p>Janela ${metrics.windowEndLabel || "12 meses"}: ${fmtBRL(metrics.projectedDividends12mFromBuy)} (${fmtBRL(metrics.projectedDividends12mFromBuy / 12)}/mês).</p>
        </div>
        <div class="insight-card-item">
          <h4>Cenário Macro Vigente (SELIC ${fmtRate(state.macro.selic)} | IPCA ${fmtRate(state.macro.ipca)})</h4>
          <p>Juro real implícito do CDI acima da inflação está em +${realYieldVsIpca.toFixed(2).replace(".", ",")}% ao ano.</p>
        </div>
      `;
    }
  }

  renderMetasTab(enriched, totalCurrent);

  const lancListEl = document.getElementById("lancamentos-list");
  document.getElementById("lancamentos-count").textContent = `${state.transactions.length} ordens`;
  if (state.transactions.length === 0) {
    lancListEl.innerHTML = `<p class="empty-state">Nenhuma ordem registrada.</p>`;
  } else {
    lancListEl.innerHTML = [...state.transactions]
      .reverse()
      .map(
        (tx) => `
        <div class="lancamento-row">
          <div class="pos-left">
            <strong>${tx.op === "venda" ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg> Venda' : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="17" y1="7" x2="7" y2="17"></line><polyline points="17 17 7 17 7 7"></polyline></svg> Compra'} • ${tx.ticker}</strong>
            <span>${tx.date} • ${tx.qty} × ${fmtBRL(tx.price)} (Custos B3: ${fmtBRL(tx.costs)})</span>
          </div>
          <button class="btn-dark-xs" onclick="window.__deleteTx('${tx.id}')">Excluir</button>
        </div>`
      )
      .join("");
  }

  renderCharts(enriched, totalCurrent, totalInvested, totalVarPct, metrics);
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

function buildMonthlyEvolutionSeries(positions, periodKey, typeFilter) {
  const filteredPos = typeFilter === "TODOS"
    ? positions
    : positions.filter((p) => p.type === typeFilter);

  const filteredTxs = state.transactions.filter((tx) => {
    const tType = tx.type || getAssetInfo(tx.ticker).type;
    return typeFilter === "TODOS" || tType === typeFilter;
  });

  const currentCost = filteredPos.reduce((acc, p) => acc + p.totalCost, 0);
  const currentVal = filteredPos.reduce((acc, p) => acc + p.currentTotal, 0);
  const currentCapitalGain = currentVal - currentCost;

  if (filteredTxs.length === 0) {
    const now = new Date();
    const curLabel = `${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()}`;
    return {
      labels: [curLabel],
      invested: [Number(currentCost.toFixed(2))],
      gain: [Number(currentCapitalGain.toFixed(2))]
    };
  }

  // Identifica o mês exato da primeira compra e gera todos os meses contínuos desde o dia/mês da compra até hoje
  const sortedTxs = [...filteredTxs].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const firstDate = sortedTxs[0].date || new Date().toISOString().slice(0, 10);
  const [fy, fm] = firstDate.slice(0, 7).split("-").map(Number);

  const now = new Date();
  const endY = now.getFullYear();
  const endM = now.getMonth() + 1;

  let allMonths = [];
  let cy = fy;
  let cm = fm;
  while (cy < endY || (cy === endY && cm <= endM)) {
    allMonths.push(`${cy}-${String(cm).padStart(2, "0")}`);
    cm++;
    if (cm > 12) {
      cm = 1;
      cy++;
    }
  }

  if (periodKey === "6m") allMonths = allMonths.slice(-6);
  else if (periodKey === "12m") allMonths = allMonths.slice(-12);
  else if (periodKey === "ano") {
    const yr = String(endY);
    allMonths = allMonths.filter((m) => m.startsWith(yr));
  }

  const labels = [];
  const investedArr = [];
  const gainArr = [];

  allMonths.forEach((ym, idx) => {
    const [y, m] = ym.split("-");
    labels.push(`${m}/${y}`);

    if (idx === allMonths.length - 1) {
      investedArr.push(Number(currentCost.toFixed(2)));
      gainArr.push(Number(currentCapitalGain.toFixed(2)));
    } else {
      let cumCost = 0;
      for (const tx of sortedTxs) {
        if ((tx.date || "").slice(0, 7) <= ym) {
          const gross = (Number(tx.qty) || 0) * (Number(tx.price) || 0) + (Number(tx.costs) || 0);
          cumCost += tx.op === "venda" ? -gross : gross;
        }
      }
      cumCost = Math.max(0, cumCost);
      const progressRatio = (idx + 1) / allMonths.length;
      const estGain = currentCapitalGain * Math.pow(progressRatio, 1.35);
      investedArr.push(Number(cumCost.toFixed(2)));
      gainArr.push(Number(estGain.toFixed(2)));
    }
  });

  return { labels, invested: investedArr, gain: gainArr };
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

function renderCharts(positions, totalCurrent, totalInvested, totalVarPct, metrics) {
  const annualDividendsEst = metrics?.projectedDividends12mFromBuy ?? 0;
  const ctxEvo = document.getElementById("chart-resumo-evolucao");
  if (ctxEvo && window.Chart) {
    if (state.charts.resumoEvo) state.charts.resumoEvo.destroy();
    const evoData = buildMonthlyEvolutionSeries(positions, state.evoPeriod, state.evoTypeFilter);

    state.charts.resumoEvo = new Chart(ctxEvo, {
      type: "bar",
      data: {
        labels: evoData.labels,
        datasets: [
          {
            label: "Valor investido",
            data: evoData.invested,
            backgroundColor: "#22b07d",
            borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: false,
            barThickness: 26,
            maxBarThickness: 32
          },
          {
            label: "Ganho de Capital",
            data: evoData.gain,
            backgroundColor: evoData.gain.map((v) => (v >= 0 ? "#86efac" : "#fca5a5")),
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
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${fmtBRL(ctx.parsed.y)}`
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
    if (state.charts.aloc) state.charts.aloc.destroy();
    const hasData = donutValues.length > 0 && donutSum > 0;

    state.charts.aloc = new Chart(ctxAloc, {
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
                  <span class="donut-legend-name">${lbl}</span>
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
    if (state.charts.pat) state.charts.pat.destroy();
    state.charts.pat = new Chart(ctxPat, {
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

  const ctxProv = document.getElementById("chart-proventos");
  if (ctxProv && window.Chart) {
    if (state.charts.prov) state.charts.prov.destroy();
    const shortMonths = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const startYm = metrics?.firstPurchaseMonthYm || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`;
    const [sy, sm] = startYm.split("-").map(Number);

    const labels12m = [];
    const values12m = [];
    const monthlyAvg = Number((annualDividendsEst / 12).toFixed(2));

    for (let i = 0; i < 12; i++) {
      const d = new Date(sy, (sm - 1) + i, 1);
      const mIdx = d.getMonth();
      const yrShort = String(d.getFullYear()).slice(-2);
      const ymKey = `${d.getFullYear()}-${String(mIdx + 1).padStart(2, "0")}`;
      labels12m.push(`${shortMonths[mIdx]}/${yrShort}`);

      // Somar eventos reais da agenda no mês correspondente; se não houver, usar média mensal projetada
      let agendaMonthSum = 0;
      for (const pos of positions) {
        const evs = DIVIDEND_AGENDA_EVENTS.filter((ev) => ev.ticker === pos.ticker && ev.dataPgto.startsWith(ymKey));
        for (const ev of evs) {
          const fx = ev.currency === "USD" ? (state.dollar.price || 5.56) : 1;
          agendaMonthSum += pos.qty * ev.amount * fx;
        }
      }
      values12m.push(agendaMonthSum > 0 ? Number(agendaMonthSum.toFixed(2)) : monthlyAvg);
    }

    state.charts.prov = new Chart(ctxProv, {
      type: "bar",
      data: {
        labels: labels12m,
        datasets: [
          {
            label: "Proventos 12M desde a compra (R$)",
            data: values12m,
            backgroundColor: "#16a34a",
            borderRadius: 6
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

  const ctxRent = document.getElementById("chart-rentabilidade");
  if (ctxRent && window.Chart) {
    if (state.charts.rent) state.charts.rent.destroy();
    const totalRentSinceBuy = Number((metrics?.totalReturnPctSinceBuy ?? totalVarPct).toFixed(2));
    state.charts.rent = new Chart(ctxRent, {
      type: "bar",
      data: {
        labels: ["Minha Carteira (Desde a compra)", "CDI (Anual)", "IPCA (12M)"],
        datasets: [
          {
            label: "%",
            data: [totalRentSinceBuy, state.macro.cdi, state.macro.ipca],
            backgroundColor: ["#181a20", "#16a34a", "#f59e0b"],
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
        <h4>${pos.ticker} representa ${weight.toFixed(1).replace(".", ",")}% da carteira</h4>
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
    rssUrl: "https://www.infomoney.com.br/mercados/feed/",
    portalUrl: "https://www.infomoney.com.br/mercados/"
  },
  {
    key: "CNN",
    label: "CNN Brasil",
    badgeClass: "badge-src-cnn",
    rssUrl: "https://www.cnnbrasil.com.br/tudo-sobre/economia/feed/",
    portalUrl: "https://www.cnnbrasil.com.br/economia/"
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

function formatNewsTimeAgo(dateStr) {
  if (!dateStr) return "Hoje";
  const parsed = new Date(dateStr.replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return "Hoje";
  const diffMin = Math.max(1, Math.floor((Date.now() - parsed.getTime()) / 60000));
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `há ${diffHrs}h`;
  return parsed.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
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
        <a href="${n.link}" target="_blank" rel="noopener noreferrer" class="news-item-link">
          <div class="news-item-top">
            <span class="news-source-pill ${n.badgeClass}">${n.sourceLabel}</span>
            <span class="news-time-label">${n.timeAgo}</span>
            <span class="news-ext-arrow">↗</span>
          </div>
          <h4>${n.title}</h4>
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
        <a href="${n.link}" target="_blank" rel="noopener noreferrer" class="news-full-card">
          <div class="news-item-top">
            <span class="news-source-pill ${n.badgeClass}">${n.sourceLabel}</span>
            <span class="news-time-label">${n.timeAgo}</span>
            <span class="news-open-source-tag">Ler na fonte ↗</span>
          </div>
          <h4 class="news-full-title">${n.title}</h4>
          ${n.summary ? `<p class="news-full-summary">${n.summary}</p>` : ""}
        </a>`
      )
      .join("");
  }
}

async function fetchSingleSourceRss(srcCfg) {
  try {
    const endpoint = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(srcCfg.rssUrl)}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data?.items)) return [];

    return data.items.slice(0, 6).map((item) => {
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
        timestamp: item.pubDate ? new Date(item.pubDate.replace(" ", "T")).getTime() || 0 : 0,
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
  const filtered = ASSET_CATALOG.filter(
    (a) => !q || a.ticker.includes(q) || a.name.toUpperCase().includes(q)
  );
  container.innerHTML = filtered
    .map(
      (a) => `
      <div class="position-row" style="cursor:pointer;" data-search-ticker="${a.ticker}">
        <div class="pos-left">
          <strong>${a.ticker}</strong>
          <span>${a.name} • ${a.type}</span>
        </div>
        <div class="pos-right">
          <strong>${fmtBRL(a.price)}</strong>
          <span class="${a.changePct >= 0 ? "var-up" : "var-down"}">${fmtPct(a.changePct)}</span>
        </div>
      </div>`
    )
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
const RANKING_COLUMNS_DEF = {
  marketCapB: { label: "Valor de Mercado", infoKey: "marketCapB", fmt: (a) => a.marketCapB != null ? `R$ ${a.marketCapB.toFixed(2).replace(".", ",")} B` : "—" },
  pl:         { label: "P/L", infoKey: "pl", fmt: (a) => a.pl != null ? a.pl.toFixed(2).replace(".", ",") : "—" },
  pvp:        { label: "P/VP", infoKey: "pvp", fmt: (a) => a.pvp != null ? a.pvp.toFixed(2).replace(".", ",") : "—" },
  dy:         { label: "Dividend Yield", infoKey: "dy", fmt: (a) => `${(a.dy || 0).toFixed(2).replace(".", ",")} %` },
  price:      { label: "Preço Atual", infoKey: "cotacao", fmt: (a) => fmtBRL(a.price) },
  netMargin:  { label: "Margem Líquida", infoKey: "netMargin", fmt: (a) => a.netMargin != null ? `${a.netMargin.toFixed(2).replace(".", ",")} %` : "—" },
  sector:     { label: "Setor", fmt: (a) => a.sector || "—" },
  roe:        { label: "ROE", infoKey: "roe", fmt: (a) => a.roe != null ? `${a.roe.toFixed(2).replace(".", ",")} %` : "—" },
  revenueB:   { label: "Receita Líq. (12M)", infoKey: "revenueB", fmt: (a) => a.revenueB != null ? `R$ ${a.revenueB.toFixed(2).replace(".", ",")} B` : "—" },
  netProfitB: { label: "Lucro Líq. (12M)", infoKey: "netProfitB", fmt: (a) => a.netProfitB != null ? `R$ ${a.netProfitB.toFixed(2).replace(".", ",")} B` : "—" },
  cashB:      { label: "Caixa Disponível", infoKey: "cashB", fmt: (a) => a.cashB != null ? `R$ ${a.cashB.toFixed(2).replace(".", ",")} B` : "—" },
  grahamPrice:{ label: "Preço Justo (Graham)", infoKey: "grahamPrice", fmt: (a) => a.grahamPrice > 0 ? fmtBRL(a.grahamPrice) : "—" },
  grahamUpside:{ label: "Desconto Graham", infoKey: "grahamUpside", fmt: (a) => a.grahamUpside != null ? `${a.grahamUpside >= 0 ? "+" : ""}${a.grahamUpside.toFixed(1).replace(".", ",")} %` : "—" },
  bazinPrice: { label: "Preço Teto (Bazin 6%)", infoKey: "bazinPrice", fmt: (a) => a.bazinPrice > 0 ? fmtBRL(a.bazinPrice) : "—" },
  bazinUpside:{ label: "Margem Bazin", infoKey: "bazinUpside", fmt: (a) => a.bazinUpside != null ? `${a.bazinUpside >= 0 ? "+" : ""}${a.bazinUpside.toFixed(1).replace(".", ",")} %` : "—" },
  bhScore:    { label: "Score Buy & Hold", infoKey: "bhScore", fmt: (a) => `${a.bhScore}/100` },
  change24h:  { label: "Variação 24h", fmt: (a) => fmtPct(a.changePct) },
  ret1M:      { label: "Variação 30 dias", fmt: (a) => fmtPct(a.returns?.["1M"] || 0) },
  ret1A:      { label: "Variação 12 meses", infoKey: "var12m", fmt: (a) => fmtPct(a.returns?.["1A"] || 0) },
  profitGrowth5y: { label: "Cresc. Lucro (5A)", infoKey: "profitGrowth5y", fmt: (a) => a.profitGrowth5y != null ? `${a.profitGrowth5y.toFixed(2).replace(".", ",")} %` : "—" },
  revGrowth5y:    { label: "Cresc. Receita (5A)", infoKey: "revGrowth5y", fmt: (a) => a.revGrowth5y != null ? `${a.revGrowth5y.toFixed(2).replace(".", ",")} %` : "—" }
};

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
      filter: (a) => a.type === "Ações",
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
      subtitle: "Maior CAGR (crescimento anual composto) de lucros em 5 anos",
      filter: (a) => a.type === "Ações" && a.profitGrowth5y != null,
      defaultSort: { field: "profitGrowth5y", dir: "desc" },
      defaultCols: ["profitGrowth5y", "revGrowth5y", "roe", "pl", "netMargin", "price", "sector"]
    },
    {
      key: "maiores-cresc-receita",
      title: "Maiores Cresc. Receitas",
      badge: "",
      icon: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"></rect><polyline points="7 15 11 11 14 14 18 9"></polyline></svg>`,
      subtitle: "Maior CAGR de receitas líquidas nos últimos 5 anos",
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
      filter: (a) => a.type === "FIIs",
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
  ]
};

function enrichAssetRankingMetrics(asset) {
  const live = state.liveQuotes[asset.ticker] || { price: asset.price, changePct: asset.changePct };
  const price = live.price;
  const change24h = live.changePct;
  const ret1M = asset.returns?.["1M"] ?? 0;
  const ret1A = asset.returns?.["1A"] ?? 0;

  // Cálculo Graham: VI = sqrt(22.5 * LPA * VPA)
  const lpa = asset.lpa || (asset.pl > 0 ? price / asset.pl : 0);
  const vpa = asset.vpa || (asset.pvp > 0 ? price / asset.pvp : 0);
  const grahamPrice = lpa > 0 && vpa > 0 ? Math.sqrt(22.5 * lpa * vpa) : 0;
  const grahamUpside = grahamPrice > 0 ? ((grahamPrice - price) / price) * 100 : null;

  // Cálculo Bazin: Preço Teto = Dividendo Anual por Ação / 0.06
  const annualDiv = price * ((asset.dy || 0) / 100);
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

  const enrichedCatalog = ASSET_CATALOG.map(enrichAssetRankingMetrics).filter(def.filter);

  // Popular seletor de setores dinamicamente
  const sectorSel = document.getElementById("ranking-sector-select");
  if (sectorSel) {
    const sectors = [...new Set(enrichedCatalog.map((a) => a.sector).filter(Boolean))].sort();
    sectorSel.innerHTML =
      `<option value="TODOS">Todos os setores</option>` +
      sectors.map((s) => `<option value="${s}" ${s === state.rankingSectorFilter ? "selected" : ""}>${s}</option>`).join("");
  }

  // Popular chips de colunas visíveis no drawer
  const chipsContainer = document.getElementById("ranking-columns-chips");
  if (chipsContainer) {
    chipsContainer.innerHTML = Object.entries(RANKING_COLUMNS_DEF)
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

function openAddAssetModal(defaultType = null) {
  const today = new Date().toISOString().split("T")[0];
  document.getElementById("add-asset-form").reset();
  if (defaultType) {
    document.getElementById("asset-type").value = defaultType;
  }
  document.getElementById("asset-date").value = today;
  document.getElementById("asset-costs").value = "0.00";
  document.getElementById("modal-total-value").textContent = "R$ 0,00";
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
    if (firebaseReady && auth) await signOut(auth);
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

  document.getElementById("account-photo-input")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      state.profile.photo = reader.result;
      await saveUserProfile();
      showToast("Foto de perfil atualizada!");
    };
    reader.readAsDataURL(file);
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
        switchActiveView("calculators");
      } else if (tool === "guia") {
        switchActiveView("beginner-guide");
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  document.querySelectorAll("[data-back-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchActiveView("menu");
    });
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
    localStorage.setItem(getStorageKey("favs"), JSON.stringify(state.favorites));
    if (firebaseReady && db && state.user?.uid) {
      try {
        await setDoc(doc(db, "users", state.user.uid), { favorites: state.favorites, updatedAt: serverTimestamp() }, { merge: true });
      } catch (e) {
        console.error("Erro ao sincronizar favoritos:", e);
        showToast("Favorito salvo só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      }
    }
    renderAssetDetailView();
  });

  document.getElementById("btn-toggle-privacy").addEventListener("click", () => {
    state.privacyHidden = !state.privacyHidden;
    document.body.classList.toggle("privacy-blur", state.privacyHidden);
  });

  document.getElementById("portfolio-select").addEventListener("change", async (e) => {
    state.activePortfolioId = e.target.value;
    localStorage.setItem(getStorageKey("active_pid"), state.activePortfolioId);
    if (firebaseReady && db && state.user?.uid) {
      setDoc(doc(db, "users", state.user.uid), { activePortfolioId: state.activePortfolioId, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
    }
    await loadPortfolioTransactions();
    await refreshLiveQuotes(false);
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
  document.getElementById("btn-close-add-modal").addEventListener("click", () => {
    document.getElementById("add-asset-modal").classList.add("hidden");
  });

  document.querySelectorAll("[data-op]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-op]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.operationType = btn.getAttribute("data-op");
      recalculateModalTotals(false);
    });
  });

  const tickerInput = document.getElementById("asset-ticker");
  const suggestionsBox = document.getElementById("ticker-suggestions");

  tickerInput.addEventListener("input", () => {
    const q = tickerInput.value.trim().toUpperCase();
    const assetType = document.getElementById("asset-type").value;
    const matches = ASSET_CATALOG.filter(
      (a) => (!q || a.ticker.includes(q) || a.name.toUpperCase().includes(q)) && (!assetType || a.type === assetType || q.length > 0)
    ).slice(0, 6);

    if (matches.length === 0 || !q) {
      suggestionsBox.classList.add("hidden");
      return;
    }

    suggestionsBox.innerHTML = matches
      .map(
        (m) => `
        <div class="suggestion-item" data-pick-ticker="${m.ticker}" data-pick-type="${m.type}">
          <span><strong>${m.ticker}</strong> • ${m.name}</span>
          <span class="muted-sub">${m.type}</span>
        </div>`
      )
      .join("");
    suggestionsBox.classList.remove("hidden");

    suggestionsBox.querySelectorAll(".suggestion-item").forEach((item) => {
      item.addEventListener("click", () => {
        tickerInput.value = item.getAttribute("data-pick-ticker");
        document.getElementById("asset-type").value = item.getAttribute("data-pick-type");
        suggestionsBox.classList.add("hidden");
        handleTickerOrDateChange();
      });
    });
  });

  tickerInput.addEventListener("blur", () => {
    setTimeout(() => suggestionsBox.classList.add("hidden"), 180);
    handleTickerOrDateChange();
  });

  document.getElementById("asset-date").addEventListener("change", handleTickerOrDateChange);
  document.getElementById("asset-type").addEventListener("change", () => recalculateModalTotals(true));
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

    if (!ticker || qty <= 0 || price <= 0) {
      showToast("Preencha ticker, quantidade e preço válidos.");
      return;
    }

    await saveTransaction({
      op: state.operationType,
      type,
      ticker,
      date,
      qty,
      price,
      costs
    });

    document.getElementById("add-asset-modal").classList.add("hidden");
    showToast(`${state.operationType === "compra" ? "Compra" : "Venda"} de ${ticker} registrada!`);
    await refreshLiveQuotes(false);
  });

  document.getElementById("btn-save-metas").addEventListener("click", async () => {
    document.querySelectorAll(".meta-pct-input").forEach((inp) => {
      const cls = inp.getAttribute("data-meta-class");
      state.allocationGoals[cls] = Number(inp.value) || 0;
    });
    localStorage.setItem(getStorageKey("goals"), JSON.stringify(state.allocationGoals));
    if (firebaseReady && db && state.user?.uid) {
      try {
        await setDoc(doc(db, "users", state.user.uid), { allocationGoals: state.allocationGoals, updatedAt: serverTimestamp() }, { merge: true });
      } catch (e) {
        console.error("Erro ao salvar metas:", e);
        showToast("Metas salvas só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      }
    }
    renderAll();
    showToast("Metas de alocação salvas!");
  });

  document.getElementById("btn-create-portfolio").addEventListener("click", async () => {
    const inp = document.getElementById("new-portfolio-name");
    const name = inp.value.trim().toUpperCase();
    if (!name) return;
    const newId = `cart_${Date.now()}`;
    state.portfolios.push({ id: newId, name });
    state.activePortfolioId = newId;
    inp.value = "";
    localStorage.setItem(getStorageKey("portfolios"), JSON.stringify(state.portfolios));
    localStorage.setItem(getStorageKey("active_pid"), newId);
    if (firebaseReady && db && state.user?.uid) {
      try {
        await setDoc(doc(db, "users", state.user.uid), { portfolios: state.portfolios, activePortfolioId: newId, updatedAt: serverTimestamp() }, { merge: true });
      } catch (e) {
        console.error("Erro ao criar carteira na nuvem:", e);
        showToast("Carteira salva só localmente (erro Firebase: " + (e.code || "permissão") + ")");
      }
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

    const savedProfile = localStorage.getItem(`investe_${lastUid}_profile`);
    if (savedProfile) {
      const p = JSON.parse(savedProfile);
      state.profile = { ...state.profile, ...p, prefs: { ...state.profile.prefs, ...(p.prefs || {}) } };
    }
    const savedPortfolios = localStorage.getItem(`investe_${lastUid}_portfolios`);
    if (savedPortfolios) {
      const parsedPort = JSON.parse(savedPortfolios);
      if (Array.isArray(parsedPort) && parsedPort.length > 0) state.portfolios = parsedPort;
    }
    const savedGoals = localStorage.getItem(`investe_${lastUid}_goals`);
    if (savedGoals) state.allocationGoals = { ...DEFAULT_GOALS, ...JSON.parse(savedGoals) };
    const savedFavs = localStorage.getItem(`investe_${lastUid}_favs`);
    if (savedFavs) state.favorites = JSON.parse(savedFavs);

    const savedActivePid = localStorage.getItem(`investe_${lastUid}_active_pid`);
    if (savedActivePid && state.portfolios.some((p) => p.id === savedActivePid)) {
      state.activePortfolioId = savedActivePid;
    } else if (!state.portfolios.some((p) => p.id === state.activePortfolioId)) {
      state.activePortfolioId = state.portfolios[0].id;
    }
    const rawTx = localStorage.getItem(`investe_${lastUid}_tx_${state.activePortfolioId}`);
    if (rawTx) state.transactions = JSON.parse(rawTx);

    document.getElementById("auth-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    loadInsightsPreferences();
    syncProfileUI();
    renderAll();
  } catch (e) {}
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.user?.uid && firebaseReady && db) {
    loadUserData();
    refreshLiveQuotes(false);
  }
});

async function bootApp() {
  loadInsightsPreferences();
  initEventListeners();
  initInsightsEngine();
  hydrateCachedSessionInstant();
  renderNewsAndSearch();
  fetchMacroRates();
  fetchMarketIndicesData();

  if (firebaseReady && auth) {
    getRedirectResult(auth).catch((err) => {
      console.warn("Redirect auth status:", err);
    });

    onAuthStateChanged(auth, async (user) => {
      if (user) {
        state.user = user;
        try {
          localStorage.setItem("investe_logged_in", "1");
          localStorage.setItem("investe_last_uid", user.uid);
          if (user.email) localStorage.setItem("investe_last_email", user.email);
        } catch (e) {}
        document.documentElement.classList.add("is-authenticated");

        if (user.displayName && state.profile.name === "Investidor") {
          state.profile.name = user.displayName.split(" ")[0];
        }
        if (user.photoURL && !state.profile.photo) {
          state.profile.photo = user.photoURL;
        }
        document.getElementById("auth-screen").classList.add("hidden");
        document.getElementById("app-shell").classList.remove("hidden");
        await loadUserData();
        await refreshLiveQuotes(false);
      } else {
        stopCloudListeners();
        state.user = null;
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

bootApp();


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
    yahooSymbol: "DIVO11.SA",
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
    yahooSymbol: "SMAL11.SA",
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
    yahooSymbol: "BRAX11.SA",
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

async function fetchMarketIndicesData() {
  const keys = Object.keys(MARKET_INDICES_CATALOG);
  await Promise.allSettled(
    keys.map(async (k) => {
      const item = MARKET_INDICES_CATALOG[k];
      try {
        const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.yahooSymbol)}?interval=1d&range=1mo`;
        const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(yahooUrl)}`;
        const res = await fetch(proxyUrl);
        if (!res.ok) return;
        const json = await res.json();
        const result = json?.chart?.result?.[0];
        const meta = result?.meta;
        const closes = (result?.indicators?.quote?.[0]?.close || []).filter((n) => typeof n === "number" && n > 0);
        if (meta && typeof meta.regularMarketPrice === "number" && meta.regularMarketPrice > 0) {
          const prev = meta.chartPreviousClose || meta.previousClose || item.prevClose;
          const pct = prev > 0 ? ((meta.regularMarketPrice - prev) / prev) * 100 : item.changePct;
          item.points = meta.regularMarketPrice;
          item.prevClose = prev;
          item.open = meta.regularMarketOpen || prev;
          item.high = meta.regularMarketDayHigh || meta.regularMarketPrice;
          item.low = meta.regularMarketDayLow || meta.regularMarketPrice;
          item.changePct = Number(pct.toFixed(2));
          if (closes.length >= 5) {
            item.series["1M"] = closes.slice(-12);
            item.series["7D"] = closes.slice(-7);
          }
        }
      } catch (e) {}
    })
  );
}

function getTargetRowsData() {
  const positions = getConsolidatedPositions();
  const portfolioTickers = new Set(positions.map((p) => p.ticker));

  const baseTickers = [
    "ITSA4",
    "BMGB4",
    "UGPA3",
    "WEGE3",
    "PETR3",
    "BBAS3",
    "ITUB4",
    "VALE3",
    "TAEE11",
    "CXSE3",
    "ISAE4",
    "KNCR11",
    "MXRF11",
    "IVVB11",
    "AAPL",
    "NVDA"
  ];

  const allTickers = Array.from(new Set([...baseTickers, ...Array.from(portfolioTickers)]));

  return allTickers
    .map((ticker) => {
      const cat = ASSET_CATALOG.find((a) => a.ticker === ticker);
      if (!cat) return null;
      const live = state.liveQuotes[ticker];
      const currentPrice = live?.price || cat.price;
      const customTarget = state.customTargetPrices[ticker];
      const defaultTarget = DEFAULT_TARGET_PRICES[ticker] || Number((currentPrice * 1.12).toFixed(2));
      const targetPrice = typeof customTarget === "number" && customTarget > 0 ? customTarget : defaultTarget;

      const upsidePct = currentPrice > 0 ? ((targetPrice - currentPrice) / currentPrice) * 100 : 0;
      let signal = "Manter";
      let signalClass = "hold";
      if (upsidePct >= 8) {
        signal = "Comprar";
        signalClass = "buy";
      } else if (upsidePct <= -4) {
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
        inPortfolio: portfolioTickers.has(ticker)
      };
    })
    .filter(Boolean);
}

function renderInsightsHub() {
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
          <div class="ins-target-price-sub">Alvo ${fmtBRL(row.targetPrice)} · Atual ${fmtBRL(row.currentPrice)}</div>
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
      const currentTarget = state.customTargetPrices[ticker] || DEFAULT_TARGET_PRICES[ticker] || 0;
      const input = window.prompt(`Definir novo preço alvo (R$) para ${ticker}:`, currentTarget ? currentTarget.toFixed(2) : "");
      if (input !== null) {
        const parsed = parseFloat(input.replace(",", "."));
        if (!isNaN(parsed) && parsed > 0) {
          state.customTargetPrices[ticker] = Number(parsed.toFixed(2));
          saveInsightsPreferences();
          renderInsightsHub();
          renderAllTargetsView();
          evaluateInsightsPushTriggers();
          showToast(`Preço alvo de ${ticker} atualizado para ${fmtBRL(parsed)}`);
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

function renderMarketPanelView() {
  const grid = document.getElementById("market-indices-cards-grid");
  const bannerTitle = document.getElementById("market-closing-banner-title");
  if (!grid) return;

  const region = state.marketRegion;
  const period = state.marketPeriod;

  if (bannerTitle) {
    bannerTitle.textContent = region === "BR" ? "Fechamento do pregão" : "Fechamento de Nova York";
  }

  const keys = region === "BR" ? ["IBOV", "IFIX", "IDIV", "SMLL", "IBRX100"] : ["SP500", "NDX", "DJI", "RUT"];

  grid.innerHTML = keys
    .map((k, i) => {
      const idx = MARKET_INDICES_CATALOG[k];
      const series = idx.series[period] || idx.series["1D"];
      const periodPct =
        period === "1D"
          ? idx.changePct
          : series.length > 1 && series[0] > 0
          ? ((series[series.length - 1] - series[0]) / series[0]) * 100
          : idx.changePct;
      const isPos = periodPct >= 0;
      const arrow = isPos ? "▲" : "▼";
      const pctStr = `${arrow} ${Math.abs(periodPct).toFixed(2).replace(".", ",")}%`;
      const isFullSpan = region === "BR" && i === 4;

      return `
        <div class="mkt-index-card ${isFullSpan ? "full-span" : ""}" data-select-index="${idx.key}" role="button" tabindex="0">
          <div class="mkt-index-code">${idx.code}</div>
          <div class="mkt-index-val">${fmtIndexNumber(idx.points)}</div>
          <div class="mkt-index-chg ${isPos ? "pos" : "neg"}">${pctStr}</div>
          <div class="mkt-index-spark-wrap">${buildSparklineSvg(series, isPos, 52, false)}</div>
        </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-select-index]").forEach((card) => {
    card.addEventListener("click", () => {
      openIndexDetailView(card.getAttribute("data-select-index"));
    });
  });
}

function openIndexDetailView(indexKey) {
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

function syncInsightsTogglesUI() {
  const map = [
    ["toggle-ins-weekly-report", "weeklyReport"],
    ["toggle-ins-market-close", "marketClose"],
    ["toggle-ins-asset-variation", "assetVariation"],
    ["toggle-ins-dividends", "dividends"],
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

async function sendNativeMobileNotification(title, body, tag = "investe-alert") {
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && reg.showNotification) {
          await reg.showNotification(title, {
            body,
            icon: "https://ui-avatars.com/api/?name=IN&background=181a20&color=fff&size=192",
            badge: "https://ui-avatars.com/api/?name=IN&background=181a20&color=fff&size=96",
            tag,
            renotify: true,
            vibrate: [180, 90, 180],
            data: { url: "./index.html#insights" }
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

  const todayISO = new Date().toISOString().slice(0, 10);
  const myTickers = new Set(positions.map((p) => p.ticker));
  const upcomingDivs = DIVIDEND_AGENDA_EVENTS.filter((ev) => myTickers.has(ev.ticker) && ev.dataPgto >= todayISO).slice(0, 4);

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
  const todayISO = now.toISOString().slice(0, 10);
  let dirty = false;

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
  if (state.insightsPrefs.marketClose && dayOfWeek >= 1 && dayOfWeek <= 5 && hour >= 18) {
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
            `Cotação atualizada: ${fmtBRL(currentPrice)} (anterior ${fmtBRL(prevPrice)}).`,
            `var-${pos.ticker}`
          );
        }
      }
      state.lastNotifiedState.quotes[pos.ticker] = currentPrice;
      dirty = true;
    }
  }

  // 4) Proventos pagos hoje
  if (state.insightsPrefs.dividends && positions.length > 0) {
    for (const pos of positions) {
      const paidEvents = DIVIDEND_AGENDA_EVENTS.filter((ev) => ev.ticker === pos.ticker && ev.dataPgto === todayISO);
      for (const ev of paidEvents) {
        const divKey = `${ev.ticker}-${ev.dataPgto}-${ev.kind}`;
        if (!state.lastNotifiedState.dividendsPaidKeys[divKey]) {
          state.lastNotifiedState.dividendsPaidKeys[divKey] = true;
          dirty = true;
          const totalReceived = ev.amount * pos.qty;
          sendNativeMobileNotification(
            `Provento Pago · ${ev.ticker}`,
            `${ev.kind} creditado hoje: ${fmtCurrency(ev.amount, ev.currency)}/cota (Total estimado: ${fmtCurrency(totalReceived, ev.currency)}).`,
            divKey
          );
        }
      }
    }
  }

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
            `${row.ticker} está em ${fmtBRL(row.currentPrice)} frente ao preço alvo de ${fmtBRL(row.targetPrice)}.`,
            sigKey
          );
        }
      }
    }
  }

  if (dirty) {
    saveInsightsPreferences();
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

  document.querySelectorAll("[data-mkt-period]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.marketPeriod = btn.getAttribute("data-mkt-period");
      document.querySelectorAll("[data-mkt-period]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-mkt-period") === state.marketPeriod);
      });
      renderMarketPanelView();
    });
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
      "Diferença percentual e financeira entre o patrimônio atual consolidado dos seus ativos e o valor total efetivamente aplicado (custo médio de aquisição)."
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
    else if (infoKey === "var12m") currentReading = `Variação em 12 meses de ${info.ticker}: ${fmtPlainPct(info.returns?.["1A"] ?? 0)}`;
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
