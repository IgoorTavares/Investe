// Investe10 — Uso Pessoal | Login Google + Multi-Carteira + Cotações B3 & EUA + Marcação Manual + Metas
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { DEFAULT_FIREBASE_CONFIG } from "./firebase-config.js";

const ASSET_CLASSES = [
  'Ações', 'FIIs', 'Stocks', 'BDRs', 'Criptomoedas', 'ETFs',
  'Reits', 'ETFs Internacionais', 'Fundos de Investimentos',
  'Tesouro Direto', 'Renda Fixa', 'Outros'
];

const USD_CLASSES = ['Stocks', 'Reits', 'ETFs Internacionais'];
const MANUAL_CLASSES = ['Tesouro Direto', 'Renda Fixa', 'Fundos de Investimentos', 'Outros'];

const CLASS_COLORS = {
  'Tesouro Direto': '#2898d8',
  'Ações': '#2dc7eb',
  'ETFs': '#5ce1e6',
  'FIIs': '#8ce99a',
  'Stocks': '#6366f1',
  'BDRs': '#8b5cf6',
  'Criptomoedas': '#f59e0b',
  'Reits': '#ec4899',
  'ETFs Internacionais': '#14b8a6',
  'Fundos de Investimentos': '#64748b',
  'Renda Fixa': '#0ea5e9',
  'Outros': '#94a3b8'
};

function createZeroedTenantState(profileData, firstWalletName) {
  return {
    profileCompleted: true,
    profile: {
      name: profileData.name || 'Investidor',
      email: profileData.email || '',
      phone: profileData.phone || '',
      photoBase64: profileData.photoBase64 || '',
      prefs: {
        keepConnected: true,
        biometry: false,
        notifDividends: true,
        notifNews: true,
        notifComments: false
      }
    },
    activeWalletId: 'wallet_default',
    brapiToken: '',
    usdBrl: 5.75,
    wallets: {
      wallet_default: {
        id: 'wallet_default',
        name: firstWalletName || 'Carteira Principal',
        orders: [],
        dividends: [],
        quotes: {},
        targets: { 'Ações': 25, 'FIIs': 25, 'Tesouro Direto': 25, 'ETFs': 25 }
      }
    }
  };
}

let appState = null;
let onboardingPhoto = '';
let privacyMode = false;
let currentClassFilter = 'TODOS';
let newsCache = [];
let usdBrlRate = 5.75;

// Firebase
let fbAuth = null;
let fbDb = null;
let currentUser = null;
let unsubscribeTenant = null;
let isApplyingRemote = false;

// Charts
let donutChartInstance = null;
let evolutionChartInstance = null;

const fmtBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const fmtUSD = (v) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v || 0);
const fmtCompactBRL = (v) => Math.abs(v) >= 1000 ? 'R$ ' + (v / 1000).toFixed(2).replace('.', ',') + 'K' : fmtBRL(v);
const fmtPct = (v) => `${(v || 0).toFixed(2).replace('.', ',')}%`;
const fmtDateBR = (iso) => {
  if (!iso) return '--';
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
};

function isUSDClass(classe) {
  return USD_CLASSES.includes(classe);
}

function getFxRate(classe) {
  return isUSDClass(classe) ? (usdBrlRate || 5.75) : 1;
}

function showTopScreen(screenId) {
  ['screen-loading', 'screen-login', 'screen-onboarding', 'screen-app'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== screenId);
  });
  lucide.createIcons();
}

document.addEventListener('DOMContentLoaded', () => {
  lucide.createIcons();
  renderClassSheetOptions();
  populateEditOrderClasses();
  bindLoginAndOnboarding();
  bindEvents();
  initGoogleMultiTenant();
  fetchMacroIndicators();
  fetchDailyEconomyNews();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
});

// =========================================================================
// 1. AUTENTICAÇÃO GOOGLE + ONBOARDING
// =========================================================================
function initGoogleMultiTenant() {
  try {
    const app = getApps().length === 0 ? initializeApp(DEFAULT_FIREBASE_CONFIG) : getApps()[0];
    fbAuth = getAuth(app);
    fbDb = getFirestore(app);

    onAuthStateChanged(fbAuth, async (user) => {
      currentUser = user;
      if (!user) {
        if (unsubscribeTenant) {
          unsubscribeTenant();
          unsubscribeTenant = null;
        }
        appState = null;
        showTopScreen('screen-login');
        return;
      }

      const localCacheKey = `investe10_tenant_${user.uid}`;
      const tenantRef = doc(fbDb, 'tenants', user.uid);

      try {
        const snap = await getDoc(tenantRef);
        if (snap.exists() && snap.data().profileCompleted) {
          appState = snap.data();
          if (appState.usdBrl) usdBrlRate = Number(appState.usdBrl);
          localStorage.setItem(localCacheKey, JSON.stringify(appState));
          startRealtimeSync(tenantRef, localCacheKey);
          showTopScreen('screen-app');
          renderAll();
        } else {
          const cached = localStorage.getItem(localCacheKey);
          if (cached) {
            appState = JSON.parse(cached);
            if (appState.usdBrl) usdBrlRate = Number(appState.usdBrl);
            startRealtimeSync(tenantRef, localCacheKey);
            showTopScreen('screen-app');
            renderAll();
          } else {
            openOnboardingForUser(user);
          }
        }
      } catch (err) {
        const cached = localStorage.getItem(localCacheKey);
        if (cached) {
          appState = JSON.parse(cached);
          if (appState.usdBrl) usdBrlRate = Number(appState.usdBrl);
          showTopScreen('screen-app');
          renderAll();
        } else {
          openOnboardingForUser(user);
        }
      }
    });
  } catch (err) {
    showTopScreen('screen-login');
  }
}

function startRealtimeSync(tenantRef, localCacheKey) {
  if (unsubscribeTenant) unsubscribeTenant();
  unsubscribeTenant = onSnapshot(tenantRef, (snap) => {
    if (!snap.exists()) return;
    const remote = snap.data();
    if (remote && remote.wallets) {
      isApplyingRemote = true;
      appState = remote;
      if (appState.usdBrl) usdBrlRate = Number(appState.usdBrl);
      localStorage.setItem(localCacheKey, JSON.stringify(appState));
      renderAll();
      isApplyingRemote = false;
    }
  }, () => {});
}

function openOnboardingForUser(user) {
  document.getElementById('onb-name').value = user.displayName || '';
  onboardingPhoto = user.photoURL || '';
  updateAvatarElement(document.getElementById('onb-avatar-preview'), onboardingPhoto, user.displayName || 'IN', true);
  showTopScreen('screen-onboarding');
}

function compressImageToBase64(file, callback) {
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 200;
      const ctx = canvas.getContext('2d');
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 200, 200);
      callback(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function bindLoginAndOnboarding() {
  document.getElementById('btn-login-google-main').addEventListener('click', async () => {
    const errEl = document.getElementById('login-error-msg');
    errEl.classList.add('hidden');
    try {
      await signInWithPopup(fbAuth, new GoogleAuthProvider());
    } catch (err) {
      errEl.textContent = 'Erro ao entrar com Google: ' + err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('onb-photo-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    compressImageToBase64(file, (b64) => {
      onboardingPhoto = b64;
      updateAvatarElement(document.getElementById('onb-avatar-preview'), b64, 'OK', true);
    });
  });

  document.getElementById('onboarding-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('onb-name').value.trim();
    const phone = document.getElementById('onb-phone').value.trim();
    const walletName = document.getElementById('onb-wallet-name').value.trim() || 'Carteira Principal';

    appState = createZeroedTenantState(
      {
        name,
        email: currentUser ? currentUser.email : '',
        phone,
        photoBase64: onboardingPhoto
      },
      walletName
    );
    appState.usdBrl = usdBrlRate;

    await saveState();
    showTopScreen('screen-app');
    renderAll();
  });
}

function getActiveWallet() {
  if (!appState.wallets[appState.activeWalletId]) {
    appState.activeWalletId = Object.keys(appState.wallets)[0];
  }
  return appState.wallets[appState.activeWalletId];
}

async function saveState() {
  if (!appState || !currentUser) return;
  appState.usdBrl = usdBrlRate;
  localStorage.setItem(`investe10_tenant_${currentUser.uid}`, JSON.stringify(appState));
  if (!isApplyingRemote && fbDb) {
    await setDoc(doc(fbDb, 'tenants', currentUser.uid), {
      ...appState,
      updatedAt: new Date().toISOString()
    }, { merge: true }).catch(() => {});
  }
}

function updateAvatarElement(el, photoUrl, nameStr, isOnboarding = false) {
  if (!el) return;
  if (photoUrl) {
    el.innerHTML = `<img src="${photoUrl}" alt="Avatar" class="w-full h-full object-cover" />`;
    el.classList.remove('border-dashed');
  } else if (isOnboarding) {
    el.innerHTML = `<i data-lucide="camera" class="w-6 h-6"></i><span class="text-[10px] font-bold mt-1">Foto opcional</span>`;
    lucide.createIcons();
  } else {
    const initials = (nameStr || 'IN').split(' ').filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('') || 'IN';
    el.textContent = initials;
  }
}

// =========================================================================
// 2. CONSOLIDAÇÃO DA CARTEIRA (COM SUPORTE BRL + USD -> BRL)
// =========================================================================
function consolidateWallet(wallet) {
  const positions = {};
  let lucroRealizadoBRL = 0;
  const sortedOrders = [...(wallet.orders || [])].sort((a, b) => a.data.localeCompare(b.data));

  sortedOrders.forEach(ord => {
    const ticker = ord.ticker.toUpperCase().trim();
    const classe = ord.classe || 'Ações';
    const fx = getFxRate(classe);
    if (!positions[ticker]) {
      const currentQuote = (wallet.quotes && wallet.quotes[ticker] !== undefined)
        ? Number(wallet.quotes[ticker])
        : Number(ord.preco) || 0;
      positions[ticker] = {
        ticker,
        classe,
        isUSD: isUSDClass(classe),
        qtd: 0,
        custoTotalOrig: 0,
        pmOrig: 0,
        atualOrig: currentQuote,
        proventosBRL: 0
      };
    }
    const p = positions[ticker];
    p.classe = classe;
    p.isUSD = isUSDClass(classe);
    const qtd = Number(ord.qtd) || 0;
    const preco = Number(ord.preco) || 0;
    const custos = Number(ord.custos) || 0;

    if (ord.tipo === 'COMPRA') {
      p.custoTotalOrig += (qtd * preco) + custos;
      p.qtd += qtd;
      p.pmOrig = p.qtd > 0 ? p.custoTotalOrig / p.qtd : 0;
      if (!wallet.quotes || wallet.quotes[ticker] === undefined) p.atualOrig = preco;
    } else if (ord.tipo === 'VENDA') {
      const liq = (qtd * preco) - custos;
      lucroRealizadoBRL += (liq - (qtd * p.pmOrig)) * fx;
      p.qtd = Math.max(0, p.qtd - qtd);
      p.custoTotalOrig = p.qtd * p.pmOrig;
    }
  });

  let totalProventosPagos = 0;
  let totalProventosProv = 0;
  (wallet.dividends || []).forEach(d => {
    const val = Number(d.valor) || 0;
    const t = d.ticker.toUpperCase().trim();
    if (d.status === 'PAGO') {
      totalProventosPagos += val;
      if (positions[t]) positions[t].proventosBRL += val;
    } else {
      totalProventosProv += val;
    }
  });

  let patrimonioTotal = 0;
  let valorInvestido = 0;

  const activeAssets = Object.values(positions)
    .filter(p => p.qtd > 0)
    .map(p => {
      const fx = getFxRate(p.classe);
      const saldoOrig = p.qtd * p.atualOrig;
      const custoOrig = p.qtd * p.pmOrig;
      const saldoBRL = saldoOrig * fx;
      const custoBRL = custoOrig * fx;
      const variacaoPct = custoOrig > 0 ? ((saldoOrig - custoOrig) / custoOrig) * 100 : 0;
      const rentabilidadePct = custoBRL > 0 ? (((saldoBRL - custoBRL) + p.proventosBRL) / custoBRL) * 100 : 0;
      patrimonioTotal += saldoBRL;
      valorInvestido += custoBRL;
      return {
        ...p,
        saldoOrig,
        custoOrig,
        saldoBRL,
        custoBRL,
        variacaoPct,
        rentabilidadePct
      };
    });

  activeAssets.forEach(a => {
    a.pctCarteira = patrimonioTotal > 0 ? (a.saldoBRL / patrimonioTotal) * 100 : 0;
  });

  const rentabilidadeGeralPct = valorInvestido > 0
    ? (((patrimonioTotal - valorInvestido) + totalProventosPagos + lucroRealizadoBRL) / valorInvestido) * 100
    : 0;

  return {
    activeAssets,
    assetsCount: activeAssets.length,
    patrimonioTotal,
    valorInvestido,
    lucroRealizadoBRL,
    rentabilidadeGeralPct,
    totalProventosPagos,
    totalProventosProv
  };
}

// =========================================================================
// 3. NOTÍCIAS DIÁRIAS & INSIGHTS
// =========================================================================
async function fetchDailyEconomyNews() {
  const fallbackNews = [
    { title: 'Copom monitora trajetória da inflação e expectativas para a Selic', source: 'Política Monetária', time: 'Hoje', link: 'https://www.bcb.gov.br' },
    { title: 'Ibovespa acompanha desempenho das commodities e agenda de dividendos da B3', source: 'Bolsa B3', time: 'Hoje', link: 'https://www.b3.com.br' },
    { title: 'Tesouro Direto: títulos IPCA+ seguem atrativos para construção de patrimônio', source: 'Tesouro Direto', time: 'Hoje', link: 'https://www.tesourodireto.com.br' },
    { title: 'Fundos Imobiliários divulgam calendário mensal de rendimentos isentos de IR', source: 'FIIs', time: 'Hoje', link: 'https://www.b3.com.br' }
  ];

  try {
    const rssUrl = encodeURIComponent('https://g1.globo.com/rss/g1/economia/');
    const res = await fetch(`https://api.rss2json.com/v1/api.json?rss_url=${rssUrl}`);
    if (res.ok) {
      const data = await res.json();
      if (data.items && data.items.length > 0) {
        newsCache = data.items.slice(0, 6).map(item => ({
          title: item.title,
          source: 'G1 Economia',
          time: item.pubDate ? item.pubDate.slice(0, 10).split('-').reverse().join('/') : 'Hoje',
          link: item.link
        }));
        renderNewsLists();
        return;
      }
    }
  } catch (_) {}

  newsCache = fallbackNews;
  renderNewsLists();
}

function renderNewsLists() {
  const html = newsCache.map(n => `
    <a href="${n.link}" target="_blank" rel="noopener" class="block py-3 hover:bg-slate-50 transition rounded-lg px-1">
      <div class="flex items-center gap-2 text-[11px] font-bold text-slate-400 mb-1">
        <span class="text-emerald-600">${n.source}</span>
        <span>•</span>
        <span>${n.time}</span>
      </div>
      <p class="text-xs sm:text-sm font-bold text-slate-800 leading-snug">${n.title}</p>
    </a>
  `).join('');

  document.getElementById('economy-news-list').innerHTML = html;
  document.getElementById('busca-news-list').innerHTML = html;
}

function renderInsightsView(wallet, metrics) {
  const listEl = document.getElementById('insights-cards-list');
  const scoreEl = document.getElementById('insight-score-value');
  const descEl = document.getElementById('insight-score-desc');

  if (metrics.assetsCount === 0) {
    scoreEl.textContent = '0';
    descEl.textContent = 'Sua carteira ainda está zerada. Adicione seu primeiro ativo para ativar os insights.';
    listEl.innerHTML = `
      <div class="lg:col-span-2 bg-white border border-slate-200/80 rounded-2xl p-6 text-center space-y-3">
        <h3 class="font-extrabold text-base text-slate-900">Comece a construir sua carteira</h3>
        <p class="text-xs text-slate-500 max-w-md mx-auto">Registre compras de Ações, FIIs, ETFs ou Tesouro Direto para receber análises automáticas de diversificação, concentração e metas.</p>
        <button onclick="window.openAddAssetModal()" class="px-5 py-2.5 rounded-xl bg-inv-dark text-white text-xs font-bold">+ Adicionar primeiro ativo</button>
      </div>
    `;
    return;
  }

  const classesUsed = new Set(metrics.activeAssets.map(a => a.classe)).size;
  const maxAsset = [...metrics.activeAssets].sort((a, b) => b.pctCarteira - a.pctCarteira)[0];
  let score = Math.max(10, Math.min(100, 40 + (classesUsed * 12) - (maxAsset && maxAsset.pctCarteira > 50 ? 15 : 0) + (metrics.totalProventosPagos > 0 ? 10 : 0)));

  scoreEl.textContent = String(score);
  descEl.textContent = score >= 75 ? 'Excelente diversificação entre classes.' : 'Carteira em formação: veja o diagnóstico abaixo.';

  // Check target deviations
  const byClassBRL = {};
  metrics.activeAssets.forEach(a => {
    byClassBRL[a.classe] = (byClassBRL[a.classe] || 0) + a.saldoBRL;
  });
  let rebalanceTip = 'Configure suas metas no Menu para receber sugestões de aporte.';
  if (wallet.targets && Object.keys(wallet.targets).length > 0) {
    let biggestGap = null;
    Object.entries(wallet.targets).forEach(([cls, targetPct]) => {
      if (targetPct <= 0) return;
      const currentPct = metrics.patrimonioTotal > 0 ? ((byClassBRL[cls] || 0) / metrics.patrimonioTotal) * 100 : 0;
      const gap = targetPct - currentPct;
      if (!biggestGap || gap > biggestGap.gap) {
        biggestGap = { cls, targetPct, currentPct, gap };
      }
    });
    if (biggestGap && biggestGap.gap > 1) {
      rebalanceTip = `Classe mais abaixo da meta: ${biggestGap.cls} está em ${biggestGap.currentPct.toFixed(1)}% (meta ${biggestGap.targetPct}%). Priorize nos próximos aportes.`;
    } else if (biggestGap) {
      rebalanceTip = 'Todas as classes estão alinhadas com as metas definidas!';
    }
  }

  listEl.innerHTML = [
    {
      icon: 'pie-chart',
      color: 'text-blue-600 bg-blue-50',
      title: `Diversificação em ${classesUsed} ${classesUsed === 1 ? 'classe' : 'classes'}`,
      text: classesUsed >= 3 ? `Patrimônio distribuído em ${classesUsed} classes distintas.` : `Considere diversificar entre Renda Variável, FIIs e Tesouro Direto.`
    },
    {
      icon: 'shield-check',
      color: 'text-emerald-600 bg-emerald-50',
      title: `Maior posição: ${maxAsset.ticker} (${maxAsset.pctCarteira.toFixed(1)}%)`,
      text: maxAsset.pctCarteira > 45 ? `Atenção: ${maxAsset.ticker} representa mais de 45% da carteira.` : `Concentração saudável por ativo individual.`
    },
    {
      icon: 'target',
      color: 'text-amber-600 bg-amber-50',
      title: 'Rebalanceamento por Meta',
      text: rebalanceTip
    }
  ].map(ins => `
    <div class="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-start gap-3.5 shadow-xs">
      <div class="w-10 h-10 rounded-xl ${ins.color} flex items-center justify-center shrink-0">
        <i data-lucide="${ins.icon}" class="w-5 h-5"></i>
      </div>
      <div>
        <h3 class="font-extrabold text-sm text-slate-900">${ins.title}</h3>
        <p class="text-xs text-slate-600 mt-1">${ins.text}</p>
      </div>
    </div>
  `).join('');
}

// =========================================================================
// 4. RENDERIZAÇÃO GERAL + MENU & CONFIGURAÇÕES DE CONTA
// =========================================================================
function renderAll() {
  if (!appState) return;
  const wallet = getActiveWallet();
  const metrics = consolidateWallet(wallet);
  const profile = appState.profile || { name: 'Investidor', email: '' };

  const hour = new Date().getHours();
  const saudacao = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
  document.getElementById('home-greeting').textContent = `${saudacao}, ${profile.name}!`;

  updateAvatarElement(document.getElementById('header-avatar-slot'), profile.photoBase64, profile.name);
  updateAvatarElement(document.getElementById('menu-user-avatar'), profile.photoBase64, profile.name);
  updateAvatarElement(document.getElementById('settings-avatar-preview'), profile.photoBase64, profile.name);

  document.getElementById('menu-user-name').textContent = profile.name;
  document.getElementById('menu-user-email').textContent = profile.email || (currentUser && currentUser.email) || '';
  document.getElementById('settings-user-email').textContent = profile.email || (currentUser && currentUser.email) || '';
  document.getElementById('settings-fullname').value = profile.name || '';
  document.getElementById('settings-phone').value = profile.phone || '';

  // Fix: populate Brapi token input from saved state
  const brapiInput = document.getElementById('cfg-brapi-token');
  if (brapiInput && document.activeElement !== brapiInput) {
    brapiInput.value = appState.brapiToken || '';
  }

  const prefs = profile.prefs || {};
  document.getElementById('toggle-keep-connected').checked = prefs.keepConnected !== false;
  document.getElementById('toggle-biometry').checked = !!prefs.biometry;
  document.getElementById('toggle-notif-dividends').checked = prefs.notifDividends !== false;
  document.getElementById('toggle-notif-news').checked = prefs.notifNews !== false;
  document.getElementById('toggle-notif-comments').checked = !!prefs.notifComments;

  document.getElementById('current-wallet-name').textContent = wallet.name;
  document.getElementById('home-card-wallet-name').textContent = wallet.name;
  document.getElementById('home-card-assets-count').textContent = `${metrics.assetsCount} ${metrics.assetsCount === 1 ? 'ativo' : 'ativos'}`;
  document.getElementById('home-card-total').textContent = fmtBRL(metrics.patrimonioTotal);
  document.getElementById('home-card-return').innerHTML = `${fmtPct(metrics.rentabilidadeGeralPct)} <i data-lucide="trending-up" class="w-3.5 h-3.5"></i>`;

  document.getElementById('wallet-patrimonio-total').textContent = fmtBRL(metrics.patrimonioTotal);
  document.getElementById('wallet-valor-investido').textContent = fmtBRL(metrics.valorInvestido);
  document.getElementById('wallet-rentabilidade-pill').innerHTML = `${metrics.rentabilidadeGeralPct >= 0 ? '+' : ''}${fmtPct(metrics.rentabilidadeGeralPct)} <i data-lucide="trending-up" class="w-3 h-3"></i>`;
  document.getElementById('meus-ativos-title').textContent = `Meus ativos (${metrics.assetsCount})`;

  renderDonutAndGroupedAssets(wallet, metrics);
  renderEvolutionBarChart(wallet, metrics);
  renderDividendsSubView(wallet, metrics);
  renderRentabilidadeSubView(wallet, metrics);
  renderInsightsView(wallet, metrics);
  renderWalletsSheet();

  lucide.createIcons();
}

function renderDonutAndGroupedAssets(wallet, metrics) {
  const filteredAssets = currentClassFilter === 'TODOS'
    ? metrics.activeAssets
    : metrics.activeAssets.filter(a => a.classe === currentClassFilter);

  const byClass = {};
  filteredAssets.forEach(a => {
    if (!byClass[a.classe]) byClass[a.classe] = { classe: a.classe, assets: [], totalSaldoBRL: 0, totalCustoBRL: 0, totalProventosBRL: 0 };
    byClass[a.classe].assets.push(a);
    byClass[a.classe].totalSaldoBRL += a.saldoBRL;
    byClass[a.classe].totalCustoBRL += a.custoBRL;
    byClass[a.classe].totalProventosBRL += a.proventosBRL;
  });

  const classGroups = Object.values(byClass).sort((a, b) => b.totalSaldoBRL - a.totalSaldoBRL);
  const emptyOverlay = document.getElementById('donut-empty-overlay');
  const legendList = document.getElementById('donut-legend-list');
  const ctx = document.getElementById('chart-donut-classes').getContext('2d');
  if (donutChartInstance) donutChartInstance.destroy();

  if (classGroups.length === 0) {
    emptyOverlay.classList.remove('hidden');
    donutChartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: { labels: ['Vazio'], datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '68%', plugins: { legend: { display: false }, tooltip: { enabled: false } } }
    });
    legendList.innerHTML = `<p class="text-xs text-center text-slate-400 py-2">Nenhum ativo cadastrado nesta carteira ainda.</p>`;
  } else {
    emptyOverlay.classList.add('hidden');
    donutChartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: classGroups.map(g => g.classe),
        datasets: [{ data: classGroups.map(g => g.totalSaldoBRL), backgroundColor: classGroups.map(g => CLASS_COLORS[g.classe] || '#2dc7eb'), borderColor: '#ffffff', borderWidth: 2 }]
      },
      options: { responsive: true, maintainAspectRatio: false, cutout: '65%', plugins: { legend: { display: false } } }
    });

    legendList.innerHTML = classGroups.map(g => {
      const pct = metrics.patrimonioTotal > 0 ? (g.totalSaldoBRL / metrics.patrimonioTotal) * 100 : 0;
      return `
        <div class="flex items-center justify-between text-xs">
          <div class="flex items-center gap-2.5">
            <span class="w-3.5 h-3.5 rounded-sm shrink-0" style="background:${CLASS_COLORS[g.classe] || '#2dc7eb'}"></span>
            <span class="font-bold text-slate-800">${g.classe}</span>
          </div>
          <span class="font-bold text-slate-700">${pct.toFixed(2).replace('.', ',')}%</span>
        </div>
      `;
    }).join('');
  }

  const groupedContainer = document.getElementById('grouped-assets-container');
  if (classGroups.length === 0) {
    groupedContainer.innerHTML = `
      <div class="lg:col-span-2 bg-white border border-slate-200/80 rounded-2xl p-6 text-center space-y-2">
        <p class="text-sm font-bold text-slate-700">Nenhum ativo na carteira "${wallet.name}"</p>
        <p class="text-xs text-slate-400">Clique em "+ Adicionar ativo" para registrar sua primeira compra.</p>
      </div>
    `;
    return;
  }

  groupedContainer.innerHTML = classGroups.map(g => {
    const varPct = g.totalCustoBRL > 0 ? ((g.totalSaldoBRL - g.totalCustoBRL) / g.totalCustoBRL) * 100 : 0;
    const rentPct = g.totalCustoBRL > 0 ? (((g.totalSaldoBRL - g.totalCustoBRL) + g.totalProventosBRL) / g.totalCustoBRL) * 100 : 0;
    const pctCart = metrics.patrimonioTotal > 0 ? Math.round((g.totalSaldoBRL / metrics.patrimonioTotal) * 100) : 0;
    const metaClasse = (wallet.targets && wallet.targets[g.classe] !== undefined) ? wallet.targets[g.classe] : 0;

    const assetsRows = g.assets.map(a => {
      const pmFmt = a.isUSD ? fmtUSD(a.pmOrig) : fmtBRL(a.pmOrig);
      const atualFmt = a.isUSD ? fmtUSD(a.atualOrig) : fmtBRL(a.atualOrig);
      const subSaldo = a.isUSD ? `<span class="text-[10px] text-slate-400 block">${fmtUSD(a.saldoOrig)}</span>` : '';
      return `
        <div class="flex items-center justify-between py-2.5 border-t border-slate-100 text-xs gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="font-extrabold text-slate-900">${a.ticker}</span>
              <button type="button" onclick="window.openManualQuoteModal('${a.ticker}', ${a.qtd}, ${a.atualOrig}, '${a.classe}')" title="Atualizar valor atual manualmente" class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold inline-flex items-center gap-0.5">
                <i data-lucide="pencil" class="w-2.5 h-2.5"></i> ${atualFmt}
              </button>
            </div>
            <span class="text-slate-400 text-[11px]">${a.qtd} un • PM ${pmFmt}</span>
          </div>
          <div class="text-right shrink-0">
            <div class="font-extrabold text-slate-900 sensitive-value">${fmtBRL(a.saldoBRL)}</div>
            ${subSaldo}
            <div class="text-[11px] font-bold ${a.variacaoPct >= 0 ? 'text-emerald-600' : 'text-rose-500'}">${a.variacaoPct >= 0 ? '+' : ''}${fmtPct(a.variacaoPct)}</div>
          </div>
        </div>
      `;
    }).join('');

    return `
      <details open class="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs group">
        <summary class="list-none cursor-pointer">
          <div class="flex items-center justify-between mb-3">
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-700 font-extrabold text-xs">${g.classe.slice(0, 2).toUpperCase()}</div>
              <span class="font-extrabold text-base text-slate-900">${g.classe} <span class="text-slate-400 font-semibold text-sm">(${g.assets.length})</span></span>
            </div>
            <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-open:rotate-90 transition"></i>
          </div>
          <div class="grid grid-cols-4 gap-2 text-xs">
            <div>
              <p class="text-slate-400 text-[11px]">Valor total</p>
              <p class="font-extrabold text-slate-900 mt-0.5 sensitive-value">${fmtCompactBRL(g.totalSaldoBRL)}</p>
            </div>
            <div>
              <p class="text-slate-400 text-[11px]">Rentabilidade</p>
              <p class="font-extrabold ${rentPct >= 0 ? 'text-emerald-600' : 'text-rose-500'} mt-0.5">${fmtPct(rentPct)}</p>
            </div>
            <div>
              <p class="text-slate-400 text-[11px]">Variação</p>
              <p class="font-extrabold text-slate-800 mt-0.5">${fmtPct(varPct)}</p>
            </div>
            <div class="text-right">
              <p class="text-slate-400 text-[11px]">% na Carteira:</p>
              <p class="font-extrabold text-slate-900 mt-0.5">${pctCart}% ${metaClasse > 0 ? `<span class="text-slate-400 font-normal">/ ${metaClasse}%</span>` : ''}</p>
            </div>
          </div>
        </summary>
        <div class="mt-3 pt-1">${assetsRows}</div>
      </details>
    `;
  }).join('');
}

function renderEvolutionBarChart(wallet, metrics) {
  const ctx = document.getElementById('chart-evolucao-barras').getContext('2d');
  if (evolutionChartInstance) evolutionChartInstance.destroy();

  const orders = [...(wallet.orders || [])].filter(o => o.data).sort((a, b) => a.data.localeCompare(b.data));
  if (orders.length === 0) {
    evolutionChartInstance = new Chart(ctx, {
      type: 'bar',
      data: { labels: ['Sem dados'], datasets: [{ label: 'Valor investido', data: [0], backgroundColor: '#22c55e', borderRadius: 6 }] },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
    });
    return;
  }

  // Build continuous monthly timeline from first order month to current month
  const firstYM = orders[0].data.slice(0, 7);
  const nowYM = new Date().toISOString().slice(0, 7);
  const months = [];
  let [curY, curM] = firstYM.split('-').map(Number);
  const [endY, endM] = nowYM.split('-').map(Number);
  while (curY < endY || (curY === endY && curM <= endM)) {
    months.push(`${curY}-${String(curM).padStart(2, '0')}`);
    curM++;
    if (curM > 12) { curM = 1; curY++; }
    if (months.length > 60) break; // cap at 5 years
  }

  let acumBRL = 0;
  const investedBars = [];
  const gainBars = [];
  const totalGain = Math.max(0, metrics.patrimonioTotal - metrics.valorInvestido);

  months.forEach((ym, idx) => {
    orders.filter(o => o.data.startsWith(ym)).forEach(o => {
      const fx = getFxRate(o.classe);
      if (o.tipo === 'COMPRA') acumBRL += ((Number(o.qtd) * Number(o.preco)) + (Number(o.custos) || 0)) * fx;
      if (o.tipo === 'VENDA') acumBRL -= ((Number(o.qtd) * Number(o.preco)) - (Number(o.custos) || 0)) * fx;
    });
    const invVal = Math.max(0, acumBRL);
    investedBars.push(Number(invVal.toFixed(2)));
    // Smooth progressive distribution of unrealized gain up to current month
    const progress = months.length > 1 ? idx / (months.length - 1) : 1;
    const estGain = idx === months.length - 1
      ? Math.max(0, metrics.patrimonioTotal - invVal)
      : totalGain * progress * (invVal > 0 ? 1 : 0);
    gainBars.push(Number(estGain.toFixed(2)));
  });

  evolutionChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: months.map(ym => `${ym.slice(5, 7)}/${ym.slice(0, 4)}`),
      datasets: [
        { label: 'Valor investido', data: investedBars, backgroundColor: '#22c55e', borderRadius: 6, maxBarThickness: 28 },
        { label: 'Ganho de Capital', data: gainBars, backgroundColor: '#86efac', borderRadius: 6, maxBarThickness: 28 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, grid: { color: '#f1f5f9' } }
      }
    }
  });
}

function renderDividendsSubView(wallet, metrics) {
  document.getElementById('div-total-pago').textContent = fmtBRL(metrics.totalProventosPagos);
  document.getElementById('div-total-prov').textContent = fmtBRL(metrics.totalProventosProv);

  const listEl = document.getElementById('dividends-list-container');
  const sorted = [...(wallet.dividends || [])].sort((a, b) => b.data.localeCompare(a.data));

  if (sorted.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-slate-400 py-4 text-center">Nenhum provento lançado nesta carteira.</p>`;
    return;
  }

  listEl.innerHTML = sorted.map(d => `
    <div class="py-3 flex items-center justify-between text-xs">
      <div>
        <span class="font-extrabold text-slate-900">${d.ticker}</span>
        <span class="px-1.5 py-0.5 ml-1 rounded text-[10px] font-bold ${d.status === 'PAGO' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}">${d.status}</span>
        <span class="text-slate-500 ml-1.5">${d.tipo} • ${fmtDateBR(d.data)}</span>
      </div>
      <div class="flex items-center gap-2.5">
        <span class="font-extrabold text-emerald-600 sensitive-value">${fmtBRL(d.valor)}</span>
        <button onclick="window.openEditDividendModal('${d.id}')" title="Editar provento" class="text-slate-400 hover:text-slate-800"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
        <button onclick="window.deleteDividend('${d.id}')" title="Excluir provento" class="text-slate-400 hover:text-rose-500"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
      </div>
    </div>
  `).join('');
}

function renderRentabilidadeSubView(wallet, metrics) {
  const ordersEl = document.getElementById('orders-history-container');
  const sorted = [...(wallet.orders || [])].sort((a, b) => b.data.localeCompare(a.data));
  const lucro = metrics ? metrics.lucroRealizadoBRL : 0;
  const darfEst = lucro > 0 ? lucro * 0.15 : 0;

  document.getElementById('darf-badge-total').textContent = `DARF Est.: ${fmtBRL(darfEst)}`;
  document.getElementById('ir-summary-box').innerHTML = `
    <div class="bg-slate-50 rounded-xl p-3"><p class="text-[11px] text-slate-500">Lucro Realizado (Vendas)</p><p class="text-base font-extrabold ${lucro >= 0 ? 'text-emerald-600' : 'text-rose-500'} mt-0.5 sensitive-value">${fmtBRL(lucro)}</p></div>
    <div class="bg-slate-50 rounded-xl p-3"><p class="text-[11px] text-slate-500">Total de Ordens</p><p class="text-base font-extrabold text-slate-900 mt-0.5">${sorted.length}</p></div>
  `;

  if (sorted.length === 0) {
    ordersEl.innerHTML = `<p class="text-xs text-slate-400 py-4 text-center">Nenhuma ordem registrada nesta carteira.</p>`;
    return;
  }

  ordersEl.innerHTML = sorted.map(o => {
    const unitFmt = isUSDClass(o.classe) ? fmtUSD(o.preco) : fmtBRL(o.preco);
    return `
      <div class="py-3 flex items-center justify-between text-xs gap-2">
        <div class="min-w-0">
          <span class="px-1.5 py-0.5 rounded font-bold text-[10px] ${o.tipo === 'COMPRA' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}">${o.tipo}</span>
          <span class="font-extrabold text-slate-900 ml-1.5">${o.ticker}</span>
          <span class="text-slate-400 ml-1">(${o.classe}) • ${fmtDateBR(o.data)}</span>
        </div>
        <div class="flex items-center gap-2.5 shrink-0">
          <span class="font-bold text-slate-800 sensitive-value">${o.qtd} x ${unitFmt}</span>
          <button onclick="window.openEditOrderModal('${o.id}')" title="Editar ordem" class="text-slate-400 hover:text-slate-800"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
          <button onclick="window.deleteOrder('${o.id}')" title="Excluir ordem" class="text-slate-400 hover:text-rose-500"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
        </div>
      </div>
    `;
  }).join('');
}

function renderWalletsSheet() {
  const wallets = Object.values(appState.wallets);
  document.getElementById('wallet-sheet-list').innerHTML = wallets.map(w => {
    const m = consolidateWallet(w);
    const isActive = w.id === appState.activeWalletId;
    return `
      <div class="py-3 flex items-center justify-between">
        <button onclick="window.selectWallet('${w.id}')" class="text-left flex-1">
          <div class="flex items-center gap-2">
            <span class="font-extrabold text-sm text-slate-900">${w.name}</span>
            ${isActive ? '<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">Ativa</span>' : ''}
          </div>
          <p class="text-xs text-slate-500 mt-0.5">${m.assetsCount} ativos • <span class="sensitive-value">${fmtBRL(m.patrimonioTotal)}</span></p>
        </button>
        ${wallets.length > 1 ? `<button onclick="window.deleteWallet('${w.id}')" class="p-2 text-slate-400 hover:text-rose-500"><i data-lucide="trash-2" class="w-4 h-4"></i></button>` : ''}
      </div>
    `;
  }).join('');
}

// =========================================================================
// 5. NAVEGAÇÃO, MODAIS DE EDIÇÃO, METAS & CALCULADORAS
// =========================================================================
window.switchMainView = (viewName) => {
  ['home', 'carteira', 'insights', 'busca', 'menu'].forEach(v => {
    document.getElementById(`view-${v}`).classList.toggle('hidden', v !== viewName);
  });

  if (viewName === 'menu') {
    document.getElementById('menu-main-panel').classList.remove('hidden');
    document.getElementById('menu-account-settings-panel').classList.add('hidden');
  }

  document.getElementById('carteira-subtabs').classList.toggle('hidden', viewName !== 'carteira');

  document.querySelectorAll('.bottom-nav-btn').forEach(btn => {
    const active = btn.dataset.nav === viewName;
    btn.classList.toggle('text-slate-900', active);
    btn.classList.toggle('text-slate-400', !active);
    const lbl = btn.querySelector('span');
    if (lbl) lbl.className = active ? 'text-[11px] font-extrabold' : 'text-[11px] font-semibold';
  });

  document.querySelectorAll('.desktop-nav-btn').forEach(btn => {
    const active = btn.dataset.nav === viewName;
    btn.className = active
      ? 'desktop-nav-btn active px-3.5 py-2 rounded-xl text-xs font-extrabold text-slate-900 bg-slate-100 flex items-center gap-1.5 transition'
      : 'desktop-nav-btn px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-50 flex items-center gap-1.5 transition';
  });

  renderAll();
};

function renderClassSheetOptions() {
  document.getElementById('asset-classes-list').innerHTML = ASSET_CLASSES.map(cls => `
    <button type="button" onclick="window.selectAssetClass('${cls}')" class="w-full py-3.5 text-left font-bold text-sm text-slate-800 hover:bg-slate-50 px-2 rounded-lg transition flex items-center justify-between">
      <span>${cls}</span>
      ${isUSDClass(cls) ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-600">USD ($)</span>' : ''}
    </button>
  `).join('');
}

function populateEditOrderClasses() {
  const sel = document.getElementById('edit-ord-classe');
  if (!sel) return;
  sel.innerHTML = ASSET_CLASSES.map(c => `<option value="${c}">${c}</option>`).join('');
}

function updateAddAssetFormCurrency() {
  const cls = document.getElementById('selected-asset-class-label').textContent;
  const usd = isUSDClass(cls);
  const priceLabel = document.getElementById('form-price-label');
  if (priceLabel) priceLabel.textContent = usd ? 'Preço em US$ (Dólar)' : 'Preço em R$';
  const qtd = parseFloat(document.getElementById('form-qtd').value) || 0;
  const price = parseFloat(document.getElementById('form-price').value) || 0;
  const costs = parseFloat(document.getElementById('form-costs').value) || 0;
  const total = (qtd * price) + costs;
  document.getElementById('form-total-preview').textContent = usd
    ? `${fmtUSD(total)} (~${fmtBRL(total * usdBrlRate)})`
    : fmtBRL(total);
}

window.selectAssetClass = (cls) => {
  document.getElementById('selected-asset-class-label').textContent = cls;
  document.getElementById('class-sheet-modal').classList.add('hidden');
  document.getElementById('class-sheet-modal').classList.remove('flex');
  updateAddAssetFormCurrency();
};

window.openAddAssetModal = () => {
  document.getElementById('form-date').value = new Date().toISOString().slice(0, 10);
  document.getElementById('form-ticker').value = '';
  document.getElementById('form-qtd').value = '';
  document.getElementById('form-price').value = '';
  document.getElementById('form-costs').value = '0';
  updateAddAssetFormCurrency();
  document.getElementById('add-asset-modal').classList.remove('hidden');
};

window.openQuickClassFilter = (cls) => {
  window.switchMainView('carteira');
  currentClassFilter = cls;
  document.getElementById('filter-class-select').value = cls;
  renderAll();
};

window.goToDividends = () => {
  window.switchMainView('carteira');
  document.querySelectorAll('.subtab-btn').forEach(b => {
    const isDiv = b.dataset.subtab === 'proventos';
    b.classList.toggle('border-inv-gold', isDiv);
    b.classList.toggle('text-slate-900', isDiv);
    b.classList.toggle('border-transparent', !isDiv);
    b.classList.toggle('text-slate-500', !isDiv);
  });
  document.getElementById('subview-resumo').classList.add('hidden');
  document.getElementById('subview-proventos').classList.remove('hidden');
  document.getElementById('subview-rentabilidade').classList.add('hidden');
};

window.selectWallet = async (id) => {
  if (appState.wallets[id]) {
    appState.activeWalletId = id;
    await saveState();
    document.getElementById('wallet-sheet-modal').classList.add('hidden');
    document.getElementById('wallet-sheet-modal').classList.remove('flex');
    renderAll();
  }
};

window.deleteWallet = async (id) => {
  if (Object.keys(appState.wallets).length <= 1) return;
  if (confirm('Excluir esta carteira?')) {
    delete appState.wallets[id];
    appState.activeWalletId = Object.keys(appState.wallets)[0];
    await saveState();
    renderAll();
  }
};

window.deleteOrder = async (id) => {
  if (!confirm('Excluir esta movimentação?')) return;
  const w = getActiveWallet();
  w.orders = w.orders.filter(o => o.id !== id);
  await saveState();
  renderAll();
};

window.openEditOrderModal = (id) => {
  const w = getActiveWallet();
  const ord = (w.orders || []).find(o => o.id === id);
  if (!ord) return;
  document.getElementById('edit-ord-id').value = ord.id;
  document.getElementById('edit-ord-tipo').value = ord.tipo;
  document.getElementById('edit-ord-classe').value = ord.classe || 'Ações';
  document.getElementById('edit-ord-ticker').value = ord.ticker;
  document.getElementById('edit-ord-data').value = ord.data;
  document.getElementById('edit-ord-qtd').value = ord.qtd;
  document.getElementById('edit-ord-preco').value = ord.preco;
  document.getElementById('edit-ord-custos').value = ord.custos || 0;
  document.getElementById('edit-order-modal').classList.remove('hidden');
  document.getElementById('edit-order-modal').classList.add('flex');
};

window.deleteDividend = async (id) => {
  if (!confirm('Excluir este provento?')) return;
  const w = getActiveWallet();
  w.dividends = w.dividends.filter(d => d.id !== id);
  await saveState();
  renderAll();
};

window.openEditDividendModal = (id) => {
  const w = getActiveWallet();
  const div = (w.dividends || []).find(d => d.id === id);
  if (!div) return;
  document.getElementById('edit-div-id').value = div.id;
  document.getElementById('edit-div-ticker').value = div.ticker;
  document.getElementById('edit-div-tipo').value = div.tipo;
  document.getElementById('edit-div-data').value = div.data;
  document.getElementById('edit-div-status').value = div.status;
  document.getElementById('edit-div-valor').value = div.valor;
  document.getElementById('edit-div-modal').classList.remove('hidden');
  document.getElementById('edit-div-modal').classList.add('flex');
};

window.openManualQuoteModal = (ticker, qtd, currentUnitPrice, classe) => {
  document.getElementById('mq-ticker').value = ticker;
  document.getElementById('mq-qtd').value = qtd;
  document.getElementById('mq-subtitle').textContent = `${ticker} (${classe}) • Qtd: ${qtd}`;
  document.getElementById('mq-unit-price').value = Number(currentUnitPrice).toFixed(4).replace(/\.?0+$/, '');
  document.getElementById('mq-total-value').value = (qtd * currentUnitPrice).toFixed(2);
  document.getElementById('manual-quote-modal').classList.remove('hidden');
  document.getElementById('manual-quote-modal').classList.add('flex');
};

function openTargetsModal() {
  const w = getActiveWallet();
  if (!w.targets) w.targets = {};
  const list = document.getElementById('targets-inputs-list');
  list.innerHTML = ASSET_CLASSES.map(cls => {
    const val = w.targets[cls] !== undefined ? w.targets[cls] : 0;
    return `
      <div class="flex items-center justify-between gap-3 py-1">
        <span class="text-xs font-bold text-slate-700">${cls}</span>
        <div class="flex items-center gap-1">
          <input type="number" min="0" max="100" step="1" data-target-cls="${cls}" value="${val}" class="target-pct-input w-20 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-extrabold text-right" />
          <span class="text-xs text-slate-400 font-bold">%</span>
        </div>
      </div>
    `;
  }).join('');

  const updateSum = () => {
    let sum = 0;
    document.querySelectorAll('.target-pct-input').forEach(inp => { sum += parseFloat(inp.value) || 0; });
    const lbl = document.getElementById('targets-sum-label');
    lbl.textContent = `${sum}%`;
    lbl.className = sum === 100 ? 'text-emerald-600' : 'text-amber-600';
  };
  document.querySelectorAll('.target-pct-input').forEach(inp => inp.addEventListener('input', updateSum));
  updateSum();

  document.getElementById('targets-modal').classList.remove('hidden');
  document.getElementById('targets-modal').classList.add('flex');
}

function openInfoModal(title, htmlBody) {
  document.getElementById('info-modal-title').textContent = title;
  document.getElementById('info-modal-body').innerHTML = htmlBody;
  document.getElementById('info-modal').classList.remove('hidden');
  document.getElementById('info-modal').classList.add('flex');
}

function openAccountSettingsSubscreen() {
  document.getElementById('menu-main-panel').classList.add('hidden');
  document.getElementById('menu-account-settings-panel').classList.remove('hidden');
}

function bindEvents() {
  document.querySelectorAll('.bottom-nav-btn, .desktop-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => window.switchMainView(btn.dataset.nav));
  });

  document.getElementById('home-wallet-card').addEventListener('click', () => window.switchMainView('carteira'));
  document.getElementById('btn-banner-insights').addEventListener('click', () => window.switchMainView('insights'));

  // Menu -> Configurações de Conta
  document.getElementById('btn-go-account-settings').addEventListener('click', openAccountSettingsSubscreen);
  document.getElementById('btn-menu-account-settings-2').addEventListener('click', openAccountSettingsSubscreen);
  document.getElementById('btn-menu-notifications').addEventListener('click', openAccountSettingsSubscreen);
  document.getElementById('btn-back-to-menu').addEventListener('click', () => {
    document.getElementById('menu-account-settings-panel').classList.add('hidden');
    document.getElementById('menu-main-panel').classList.remove('hidden');
  });

  // Menu -> Modais antes sem ação (Metas, Calculadoras, Guia, Suporte, Sobre, Backup)
  document.getElementById('btn-open-targets-modal').addEventListener('click', openTargetsModal);
  document.getElementById('btn-close-targets-modal').addEventListener('click', () => {
    document.getElementById('targets-modal').classList.add('hidden');
    document.getElementById('targets-modal').classList.remove('flex');
  });
  document.getElementById('form-targets').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    const newTargets = {};
    document.querySelectorAll('.target-pct-input').forEach(inp => {
      const val = parseFloat(inp.value) || 0;
      if (val > 0) newTargets[inp.dataset.targetCls] = val;
    });
    w.targets = newTargets;
    await saveState();
    document.getElementById('targets-modal').classList.add('hidden');
    document.getElementById('targets-modal').classList.remove('flex');
    renderAll();
  });

  document.getElementById('btn-open-calculators').addEventListener('click', () => {
    document.getElementById('calculators-modal').classList.remove('hidden');
    document.getElementById('calculators-modal').classList.add('flex');
  });
  document.getElementById('btn-close-calculators').addEventListener('click', () => {
    document.getElementById('calculators-modal').classList.add('hidden');
    document.getElementById('calculators-modal').classList.remove('flex');
  });

  document.getElementById('btn-calc-jc').addEventListener('click', () => {
    const init = parseFloat(document.getElementById('calc-jc-init').value) || 0;
    const monthly = parseFloat(document.getElementById('calc-jc-month').value) || 0;
    const rateYear = (parseFloat(document.getElementById('calc-jc-rate').value) || 0) / 100;
    const years = parseFloat(document.getElementById('calc-jc-years').value) || 0;
    const months = Math.round(years * 12);
    const rateMonth = Math.pow(1 + rateYear, 1 / 12) - 1;
    let total = init;
    for (let i = 0; i < months; i++) {
      total = (total + monthly) * (1 + rateMonth);
    }
    const invested = init + (monthly * months);
    const interest = total - invested;
    const resEl = document.getElementById('calc-jc-result');
    resEl.classList.remove('hidden');
    resEl.innerHTML = `
      <p class="text-slate-500 font-medium">Total acumulado em ${years} anos:</p>
      <p class="text-base font-extrabold text-emerald-600 mt-0.5">${fmtBRL(total)}</p>
      <p class="text-[11px] text-slate-500 mt-1">Investido: ${fmtBRL(invested)} • Juros: ${fmtBRL(interest)}</p>
    `;
  });

  document.getElementById('btn-calc-bz').addEventListener('click', () => {
    const divAnnual = parseFloat(document.getElementById('calc-bz-div').value) || 0;
    const minYield = (parseFloat(document.getElementById('calc-bz-yield').value) || 6) / 100;
    const teto = minYield > 0 ? divAnnual / minYield : 0;
    const resEl = document.getElementById('calc-bz-result');
    resEl.classList.remove('hidden');
    resEl.innerHTML = `
      <p class="text-slate-500 font-medium">Preço Teto (Yield ${(minYield * 100).toFixed(1)}%):</p>
      <p class="text-base font-extrabold text-slate-900 mt-0.5">${fmtBRL(teto)}</p>
    `;
  });

  document.getElementById('btn-open-beginner-guide').addEventListener('click', () => {
    openInfoModal('Guia Rápido de Uso', `
      <p><strong>1. Cotações Automáticas (B3):</strong> Cadastre seu token gratuito da <em>Brapi.dev</em> no Menu para atualizar Ações, FIIs e ETFs da B3 em 1 clique.</p>
      <p><strong>2. Tesouro Direto & Renda Fixa:</strong> Na aba Carteira, clique no botão com ícone de lápis ao lado de qualquer ativo para atualizar o valor de mercado ou saldo acumulado.</p>
      <p><strong>3. Investimentos Internacionais (USD):</strong> Ao selecionar <em>Stocks</em>, <em>Reits</em> ou <em>ETFs Internacionais</em>, lance o preço em dólar (US$). O app converte automaticamente para Reais usando a cotação comercial atual.</p>
      <p><strong>4. Multi-Carteira:</strong> Use o seletor no topo para separar suas corretoras (ex.: XP, RICO, XP Internacional).</p>
    `);
  });

  document.getElementById('btn-menu-support').addEventListener('click', () => {
    openInfoModal('Ajuda & Diagnóstico', `
      <p><strong>Sincronização:</strong> Seus dados são salvos automaticamente no seu navegador (cache local) e na nuvem do Firebase vinculados à sua conta Google.</p>
      <p><strong>Backup:</strong> Em <em>Configurações de Conta</em>, você pode exportar um arquivo <code>.json</code> completo com todas as suas carteiras, ordens e proventos a qualquer momento.</p>
    `);
  });

  document.getElementById('btn-menu-about').addEventListener('click', () => {
    openInfoModal('Sobre o Investe10 (Edição Pessoal)', `
      <p>Consolidador multi-carteira desenvolvido para acompanhamento pessoal de investimentos na B3, Tesouro Direto e exterior.</p>
      <p class="text-slate-400">Versão 2.0 • Dados macroeconômicos via Banco Central (SGS) e AwesomeAPI.</p>
    `);
  });

  document.getElementById('btn-close-info-modal').addEventListener('click', () => {
    document.getElementById('info-modal').classList.add('hidden');
    document.getElementById('info-modal').classList.remove('flex');
  });

  document.getElementById('btn-export-backup').addEventListener('click', () => {
    if (!appState) return;
    const blob = new Blob([JSON.stringify(appState, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `investe10-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Trocar foto
  document.getElementById('settings-photo-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    compressImageToBase64(file, async (b64) => {
      appState.profile.photoBase64 = b64;
      await saveState();
      renderAll();
    });
  });

  // Salvar Meus dados + Toggles
  document.getElementById('btn-save-account-data').addEventListener('click', async () => {
    appState.profile.name = document.getElementById('settings-fullname').value.trim() || appState.profile.name;
    appState.profile.phone = document.getElementById('settings-phone').value.trim();
    appState.profile.prefs = {
      keepConnected: document.getElementById('toggle-keep-connected').checked,
      biometry: document.getElementById('toggle-biometry').checked,
      notifDividends: document.getElementById('toggle-notif-dividends').checked,
      notifNews: document.getElementById('toggle-notif-news').checked,
      notifComments: document.getElementById('toggle-notif-comments').checked
    };
    await saveState();
    renderAll();
    alert('Dados da conta salvos!');
  });

  document.getElementById('btn-logout-google').addEventListener('click', async () => {
    if (fbAuth) await signOut(fbAuth);
  });

  document.getElementById('btn-open-wallets-from-menu').addEventListener('click', () => {
    document.getElementById('wallet-sheet-modal').classList.remove('hidden');
    document.getElementById('wallet-sheet-modal').classList.add('flex');
  });

  // Subtabs Carteira
  document.querySelectorAll('.subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.subtab;
      document.querySelectorAll('.subtab-btn').forEach(b => {
        b.classList.remove('border-inv-gold', 'text-slate-900', 'font-bold');
        b.classList.add('border-transparent', 'text-slate-500', 'font-semibold');
      });
      btn.classList.add('border-inv-gold', 'text-slate-900', 'font-bold');
      ['resumo', 'proventos', 'rentabilidade'].forEach(sv => {
        document.getElementById(`subview-${sv}`).classList.toggle('hidden', sv !== target);
      });
    });
  });

  document.getElementById('filter-class-select').addEventListener('change', (e) => {
    currentClassFilter = e.target.value;
    renderAll();
  });

  document.getElementById('btn-toggle-privacy').addEventListener('click', () => {
    privacyMode = !privacyMode;
    document.body.classList.toggle('privacy-mode', privacyMode);
    document.getElementById('icon-privacy').setAttribute('data-lucide', privacyMode ? 'eye-off' : 'eye');
    renderAll();
  });

  // Multi-Wallet Modal
  document.getElementById('btn-wallet-selector').addEventListener('click', () => {
    document.getElementById('wallet-sheet-modal').classList.remove('hidden');
    document.getElementById('wallet-sheet-modal').classList.add('flex');
  });
  document.getElementById('btn-close-wallet-sheet').addEventListener('click', () => {
    document.getElementById('wallet-sheet-modal').classList.add('hidden');
    document.getElementById('wallet-sheet-modal').classList.remove('flex');
  });
  document.getElementById('btn-new-wallet-from-sheet').addEventListener('click', async () => {
    const name = prompt('Nome da nova carteira (ex: RICO, XP Internacional, Reserva):');
    if (!name || !name.trim()) return;
    const id = 'wallet_' + Date.now();
    appState.wallets[id] = {
      id, name: name.trim(), orders: [], dividends: [], quotes: {},
      targets: { 'Ações': 25, 'FIIs': 25, 'Tesouro Direto': 25, 'ETFs': 25 }
    };
    appState.activeWalletId = id;
    await saveState();
    document.getElementById('wallet-sheet-modal').classList.add('hidden');
    document.getElementById('wallet-sheet-modal').classList.remove('flex');
    renderAll();
  });

  // Adicionar Ativo Modal
  document.getElementById('btn-open-add-asset').addEventListener('click', window.openAddAssetModal);
  document.getElementById('btn-add-asset-inline').addEventListener('click', window.openAddAssetModal);
  document.getElementById('btn-close-add-asset').addEventListener('click', () => {
    document.getElementById('add-asset-modal').classList.add('hidden');
  });

  const btnCompra = document.getElementById('btn-type-compra');
  const btnVenda = document.getElementById('btn-type-venda');
  btnCompra.addEventListener('click', () => {
    document.getElementById('form-op-type').value = 'COMPRA';
    btnCompra.className = 'py-2.5 rounded-xl bg-white shadow-xs font-bold text-sm text-slate-900 flex items-center justify-center gap-2 transition';
    btnVenda.className = 'py-2.5 rounded-xl font-semibold text-sm text-slate-600 flex items-center justify-center gap-2 transition';
  });
  btnVenda.addEventListener('click', () => {
    document.getElementById('form-op-type').value = 'VENDA';
    btnVenda.className = 'py-2.5 rounded-xl bg-white shadow-xs font-bold text-sm text-slate-900 flex items-center justify-center gap-2 transition';
    btnCompra.className = 'py-2.5 rounded-xl font-semibold text-sm text-slate-600 flex items-center justify-center gap-2 transition';
  });

  document.getElementById('btn-open-class-sheet').addEventListener('click', () => {
    document.getElementById('class-sheet-modal').classList.remove('hidden');
    document.getElementById('class-sheet-modal').classList.add('flex');
  });
  document.getElementById('btn-close-class-sheet').addEventListener('click', () => {
    document.getElementById('class-sheet-modal').classList.add('hidden');
    document.getElementById('class-sheet-modal').classList.remove('flex');
  });

  ['form-qtd', 'form-price', 'form-costs'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateAddAssetFormCurrency);
  });

  document.getElementById('add-asset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    const ticker = document.getElementById('form-ticker').value.trim().toUpperCase();
    const classe = document.getElementById('selected-asset-class-label').textContent;
    const preco = parseFloat(document.getElementById('form-price').value) || 0;

    w.orders.push({
      id: 'ord_' + Date.now(),
      tipo: document.getElementById('form-op-type').value,
      classe,
      ticker,
      data: document.getElementById('form-date').value,
      qtd: parseFloat(document.getElementById('form-qtd').value) || 0,
      preco,
      custos: parseFloat(document.getElementById('form-costs').value) || 0
    });

    if (!w.quotes) w.quotes = {};
    if (w.quotes[ticker] === undefined) w.quotes[ticker] = preco;

    await saveState();
    document.getElementById('add-asset-modal').classList.add('hidden');
    renderAll();
  });

  // Editar Ordem Modal
  document.getElementById('btn-close-edit-order').addEventListener('click', () => {
    document.getElementById('edit-order-modal').classList.add('hidden');
    document.getElementById('edit-order-modal').classList.remove('flex');
  });
  document.getElementById('form-edit-order').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    const id = document.getElementById('edit-ord-id').value;
    const idx = (w.orders || []).findIndex(o => o.id === id);
    if (idx >= 0) {
      w.orders[idx] = {
        ...w.orders[idx],
        tipo: document.getElementById('edit-ord-tipo').value,
        classe: document.getElementById('edit-ord-classe').value,
        ticker: document.getElementById('edit-ord-ticker').value.trim().toUpperCase(),
        data: document.getElementById('edit-ord-data').value,
        qtd: parseFloat(document.getElementById('edit-ord-qtd').value) || 0,
        preco: parseFloat(document.getElementById('edit-ord-preco').value) || 0,
        custos: parseFloat(document.getElementById('edit-ord-custos').value) || 0
      };
      await saveState();
    }
    document.getElementById('edit-order-modal').classList.add('hidden');
    document.getElementById('edit-order-modal').classList.remove('flex');
    renderAll();
  });

  // Manual Quote Modal (Tesouro Direto / Renda Fixa / etc.)
  document.getElementById('btn-close-mq-modal').addEventListener('click', () => {
    document.getElementById('manual-quote-modal').classList.add('hidden');
    document.getElementById('manual-quote-modal').classList.remove('flex');
  });
  document.getElementById('mq-unit-price').addEventListener('input', () => {
    const qtd = parseFloat(document.getElementById('mq-qtd').value) || 0;
    const unit = parseFloat(document.getElementById('mq-unit-price').value) || 0;
    document.getElementById('mq-total-value').value = (qtd * unit).toFixed(2);
  });
  document.getElementById('mq-total-value').addEventListener('input', () => {
    const qtd = parseFloat(document.getElementById('mq-qtd').value) || 0;
    const tot = parseFloat(document.getElementById('mq-total-value').value) || 0;
    if (qtd > 0) {
      document.getElementById('mq-unit-price').value = (tot / qtd).toFixed(6).replace(/\.?0+$/, '');
    }
  });
  document.getElementById('form-manual-quote').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    const ticker = document.getElementById('mq-ticker').value;
    const newPrice = parseFloat(document.getElementById('mq-unit-price').value) || 0;
    if (!w.quotes) w.quotes = {};
    w.quotes[ticker] = newPrice;
    await saveState();
    document.getElementById('manual-quote-modal').classList.add('hidden');
    document.getElementById('manual-quote-modal').classList.remove('flex');
    renderAll();
  });

  // Proventos
  document.getElementById('btn-open-div-modal').addEventListener('click', () => {
    document.getElementById('div-data').value = new Date().toISOString().slice(0, 10);
    document.getElementById('div-modal').classList.remove('hidden');
    document.getElementById('div-modal').classList.add('flex');
  });
  document.getElementById('btn-close-div-modal').addEventListener('click', () => {
    document.getElementById('div-modal').classList.add('hidden');
    document.getElementById('div-modal').classList.remove('flex');
  });
  document.getElementById('form-new-dividend').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    w.dividends.push({
      id: 'div_' + Date.now(),
      ticker: document.getElementById('div-ticker').value.trim().toUpperCase(),
      tipo: document.getElementById('div-tipo').value,
      data: document.getElementById('div-data').value,
      status: document.getElementById('div-status').value,
      valor: parseFloat(document.getElementById('div-valor').value) || 0
    });
    await saveState();
    document.getElementById('div-modal').classList.add('hidden');
    document.getElementById('div-modal').classList.remove('flex');
    renderAll();
  });

  // Editar Provento Modal
  document.getElementById('btn-close-edit-div').addEventListener('click', () => {
    document.getElementById('edit-div-modal').classList.add('hidden');
    document.getElementById('edit-div-modal').classList.remove('flex');
  });
  document.getElementById('form-edit-dividend').addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = getActiveWallet();
    const id = document.getElementById('edit-div-id').value;
    const idx = (w.dividends || []).findIndex(d => d.id === id);
    if (idx >= 0) {
      w.dividends[idx] = {
        ...w.dividends[idx],
        ticker: document.getElementById('edit-div-ticker').value.trim().toUpperCase(),
        tipo: document.getElementById('edit-div-tipo').value,
        data: document.getElementById('edit-div-data').value,
        status: document.getElementById('edit-div-status').value,
        valor: parseFloat(document.getElementById('edit-div-valor').value) || 0
      };
      await saveState();
    }
    document.getElementById('edit-div-modal').classList.add('hidden');
    document.getElementById('edit-div-modal').classList.remove('flex');
    renderAll();
  });

  // Busca B3
  document.getElementById('btn-search-ticker').addEventListener('click', async () => {
    const ticker = document.getElementById('input-search-ticker').value.trim().toUpperCase();
    if (!ticker) return;
    const box = document.getElementById('ticker-search-result');
    box.classList.remove('hidden');
    box.innerHTML = `<p class="text-xs text-slate-500">Consultando ${ticker} na B3...</p>`;
    const tokenParam = appState.brapiToken ? `?token=${encodeURIComponent(appState.brapiToken)}` : '';
    try {
      const res = await fetch(`https://brapi.dev/api/quote/${encodeURIComponent(ticker)}${tokenParam}`);
      const data = await res.json();
      const q = data.results && data.results[0];
      if (q && q.regularMarketPrice) {
        box.innerHTML = `
          <div class="flex items-center justify-between">
            <div>
              <p class="font-extrabold text-sm text-slate-900">${q.symbol} — ${q.shortName || ''}</p>
              <p class="text-xs text-slate-500">Variação dia: ${(q.regularMarketChangePercent || 0).toFixed(2)}%</p>
            </div>
            <p class="text-base font-extrabold text-emerald-600">${fmtBRL(q.regularMarketPrice)}</p>
          </div>
        `;
      } else {
        box.innerHTML = `<p class="text-xs text-amber-600">Ativo não encontrado ou configure seu token Brapi no Menu.</p>`;
      }
    } catch (_) {
      box.innerHTML = `<p class="text-xs text-rose-500">Erro na consulta.</p>`;
    }
  });

  document.getElementById('btn-refresh-quotes').addEventListener('click', async () => {
    await fetchMacroIndicators();
    await refreshWalletQuotes();
  });
  document.getElementById('btn-refresh-news').addEventListener('click', fetchDailyEconomyNews);

  document.getElementById('btn-save-brapi').addEventListener('click', async () => {
    appState.brapiToken = document.getElementById('cfg-brapi-token').value.trim();
    await saveState();
    alert('Token Brapi salvo!');
    refreshWalletQuotes();
  });

  document.getElementById('input-b3-file').addEventListener('change', handleB3Import);
}

async function refreshWalletQuotes() {
  const w = getActiveWallet();
  const m = consolidateWallet(w);
  // Only query B3 tickers on Brapi (skip manual classes and US classes)
  const tickers = m.activeAssets
    .filter(a => !MANUAL_CLASSES.includes(a.classe) && !USD_CLASSES.includes(a.classe))
    .map(a => a.ticker);
  if (tickers.length === 0) {
    renderAll();
    return;
  }

  const icon = document.querySelector('#btn-refresh-quotes svg');
  if (icon) icon.classList.add('spin-loading');
  const tokenParam = appState.brapiToken ? `?token=${encodeURIComponent(appState.brapiToken)}` : '';

  try {
    await Promise.all(
      tickers.map(async (t) => {
        try {
          const res = await fetch(`https://brapi.dev/api/quote/${encodeURIComponent(t)}${tokenParam}`);
          if (!res.ok) return;
          const data = await res.json();
          const q = data.results && data.results[0];
          if (q && q.regularMarketPrice) {
            if (!w.quotes) w.quotes = {};
            w.quotes[t] = Number(q.regularMarketPrice);
          }
        } catch (_) {}
      })
    );
    await saveState();
    renderAll();
  } finally {
    if (icon) icon.classList.remove('spin-loading');
  }
}

async function fetchMacroIndicators() {
  try {
    const [selicRes, ipcaRes, usdRes] = await Promise.all([
      fetch('https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json'),
      fetch('https://api.bcb.gov.br/dados/serie/bcdata.sgs.13522/dados/ultimos/1?formato=json'),
      fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL')
    ]);
    if (selicRes.ok) {
      const d = await selicRes.json();
      const s = parseFloat(d[0].valor) || 11.25;
      document.getElementById('macro-selic').textContent = `${s.toFixed(2).replace('.', ',')}%`;
      document.getElementById('macro-cdi').textContent = `${(s - 0.10).toFixed(2).replace('.', ',')}%`;
    }
    if (ipcaRes.ok) {
      const d = await ipcaRes.json();
      document.getElementById('macro-ipca').textContent = `${parseFloat(d[0].valor).toFixed(2).replace('.', ',')}%`;
    }
    if (usdRes.ok) {
      const d = await usdRes.json();
      if (d && d.USDBRL && d.USDBRL.bid) {
        usdBrlRate = parseFloat(d.USDBRL.bid) || usdBrlRate;
        const usdEl = document.getElementById('macro-usd');
        if (usdEl) usdEl.textContent = `R$ ${usdBrlRate.toFixed(2).replace('.', ',')}`;
        if (appState) renderAll();
      }
    }
  } catch (_) {}
}

function parseB3Number(raw) {
  if (typeof raw === 'number') return Math.abs(raw);
  let str = String(raw || '').replace(/[R$\s]/g, '').trim();
  if (!str) return 0;
  // Handle Brazilian (1.234,56) vs US/Excel (1234.56) formats properly
  if (str.includes(',') && str.includes('.')) {
    str = str.replace(/\./g, '').replace(',', '.');
  } else if (str.includes(',')) {
    str = str.replace(',', '.');
  }
  return Math.abs(parseFloat(str) || 0);
}

function parseB3Date(raw) {
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const str = String(raw).trim();
  // DD/MM/YYYY
  const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) return `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  // YYYY-MM-DD
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  return new Date().toISOString().slice(0, 10);
}

function handleB3Import(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (ev) => {
    try {
      const wb = XLSX.read(new Uint8Array(ev.target.result), { type: 'array', cellDates: true });
      const w = getActiveWallet();
      let imported = 0;
      wb.SheetNames.forEach(sheet => {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: '' });
        rows.forEach((row, idx) => {
          const norm = {};
          Object.keys(row).forEach(k => {
            norm[k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()] = row[k];
          });
          const rawTicker = norm['codigo de negociacao'] || norm['ticker'] || norm['ativo'] || norm['produto'] || '';
          const rawTipo = String(norm['tipo de movimentacao'] || norm['movimentacao'] || norm['operacao'] || '').toUpperCase();
          const rawData = norm['data do negocio'] || norm['data'] || norm['data movimentacao'] || '';
          const qtd = parseB3Number(norm['quantidade']);
          const preco = parseB3Number(norm['preco'] || norm['preco unitario'] || norm['valor unitario']);
          if (!rawTicker || qtd <= 0) return;

          let ticker = String(rawTicker).split('-')[0].trim().toUpperCase();
          if (/^[A-Z]{4}\d{1,2}F$/.test(ticker)) ticker = ticker.slice(0, -1);

          const tipo = rawTipo.includes('VENDA') ? 'VENDA' : 'COMPRA';
          const dataIso = parseB3Date(rawData);

          const knownUnits = ['TAEE11', 'SANB11', 'KLBN11', 'ALUP11', 'ENGI11', 'SAPR11', 'BPAC11'];
          const knownETFs = ['IVVB11', 'BOVA11', 'SMAL11', 'HASH11', 'DIVO11', 'NASD11', 'SPXI11', 'BOVV11'];
          const classe = knownETFs.includes(ticker)
            ? 'ETFs'
            : (ticker.endsWith('11') && !knownUnits.includes(ticker))
              ? 'FIIs'
              : 'Ações';

          w.orders.push({
            id: `b3_${Date.now()}_${idx}`,
            tipo,
            classe,
            ticker,
            data: dataIso,
            qtd,
            preco,
            custos: 0
          });
          imported++;
        });
      });
      await saveState();
      renderAll();
      alert(`${imported} movimentações importadas com sucesso!`);
    } catch (_) {
      alert('Erro ao processar planilha B3.');
    } finally {
      e.target.value = '';
    }
  };
  reader.readAsArrayBuffer(file);
}
