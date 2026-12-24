/* FORCE 113 Cloud Baton-Pass Mobile PWA (v1.2)
 * Zero secrets in source code. Credentials & cache live ONLY in local phone browser storage.
 * Syncs with private GitHub Gist (`pc_state.json` read-only from PC; `phone_queue.json` write-only from Phone).
 */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloaded) {
        reloaded = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker.register('./sw.js').then((r) => r.update().catch(() => {})).catch(() => {});
  });
}

const APP_BUILD_TAG = 'v1.5 (含原圖同步)';

const GITHUB_API = 'https://api.github.com';
const MODELS = ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const K_CFG = 'f113_cloud_cfg_v1';
const K_STATE = 'f113_pc_state_v1';
const K_QUEUE = 'f113_phone_queue_v1';
const K_CHAT = 'f113_cloud_chat_v1';

const MEAL_TYPES = ['早餐', '午餐', '下午點心', '晚餐', '練前/練後補給'];
const QUICK_PROMPTS = [
  { label: '🛒 配件合 Contend 3 嗎？', text: '我現在在逛單車店，幫我看這張照片裡的配件（尺寸／法式氣嘴 48mm／規格）我的 Giant Contend 3 S 號能不能用、值不值得買？' },
  { label: '🍱 外食會爆油嗎？', text: '我現在在外面準備吃這份餐點，對照我今天的剩餘熱量、蛋白質跟脂肪上限，怎麼點或怎麼搭最不爆油？' },
  { label: '🍽️ 今天剩下額度怎麼收尾？', text: '看我今天目前的剩餘熱量、蛋白質、碳水跟脂肪額度，給我一個省錢好買的下一餐建議！' },
  { label: '🦵 體感略痠課表微調？', text: '我現在下肢有點痠，對照本週課表與我的 FTP 189W／InBody，今天和明天怎麼微調比較安全？' },
];

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function nowHm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function shiftDate(iso, delta) {
  const [y, m, day] = iso.split('-').map(Number);
  const d = new Date(y, m - 1, day + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function makeTx(prefix) {
  return `ph_${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
function saveJson(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

let cfg = loadJson(K_CFG, { gistId: '', githubToken: '', geminiKey: '' });
let pcState = loadJson(K_STATE, null);
let phoneQueue = loadJson(K_QUEUE, []);
let chatHistory = loadJson(K_CHAT, []);

let activeTab = cfg.gistId && cfg.githubToken ? 'nutrition' : 'settings';
let selectedDate = todayIso();
let syncing = false;
let lastSyncAt = pcState?.exported_at || '';
let macroSliderOpen = false;
let macroSliderDraftFat = null;

function defaultMealTypeByHour() {
  const h = new Date().getHours();
  if (h < 11) return '早餐';
  if (h < 14) return '午餐';
  if (h < 17) return '下午點心';
  return '晚餐';
}

const BANQUET_PRESETS = [
  { label: '🍽️ 合菜/聚餐七分飽', desc: '聚餐／合菜（約七分飽粗估）', kcal: '750', c: '65', p: '38', f: '36', note: '中式合菜免拍照粗估（七分飽）：偏中油，晚餐補低脂蛋白即可' },
  { label: '🍻 家庭合菜大餐', desc: '家庭合菜大餐（約八九分飽粗估）', kcal: '1150', c: '95', p: '52', f: '58', note: '中式合菜免拍照粗估（大餐八九分飽）：油脂與碳水充足，晚上補乳清/豆漿拉高蛋白' },
  { label: '🍰 吃到飽/超飽大餐', desc: '吃到飽／超飽聚餐（粗估）', kcal: '1550', c: '140', p: '65', f: '76', note: '大型聚餐粗估：靠整週累計制自動消化，隔天維持正常課表不需節食補償' },
];

// Meal photo / AI estimator state
let mealForm = {
  meal_type: defaultMealTypeByHour(),
  description: '',
  kcal: '',
  carbs_g: '',
  protein_g: '',
  fat_g: '',
  notes: '',
  aiItems: [],
  imgDataUrl: '',
  imgBase64: '',
  estimating: false,
  usedAi: false,
};

// Chat state
let chatInput = '';
let chatImg = null;
let chatSending = false;

// Active preset modal
let activePreset = null;
let presetAmt = 100;
let presetMealType = '午餐';

// Scale weight form
let weightDate = todayIso();
let weightVal = '';
let weightNote = '';

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3200);
}

function ghHeaders(withBody = false) {
  const h = {
    Authorization: `Bearer ${cfg.githubToken.trim()}`,
    Accept: 'application/vnd.github+json',
  };
  if (withBody) h['Content-Type'] = 'application/json';
  return h;
}

function updateHeaderUI() {
  const sub = document.getElementById('hdrSub');
  const btn = document.getElementById('syncBtn');
  if (!cfg.gistId || !cfg.githubToken) {
    sub.textContent = '尚未綁定雲端空間｜請到「⚙️ 雲端設定」貼上 1 秒設定碼';
    btn.textContent = '⚙️ 未綁定';
    btn.className = 'sync-pill';
    return;
  }
  const ath = pcState?.athlete;
  const cd = ath ? `🏁 倒數 ${ath.days_left} 天` : 'FORCE 113';
  sub.textContent = `${cd} ｜ 電腦最新：${lastSyncAt ? lastSyncAt.slice(5, 16) : '待同步'}`;
  if (syncing) {
    btn.textContent = '🔄 同步中...';
    btn.className = 'sync-pill';
  } else if (phoneQueue.length > 0) {
    btn.textContent = `☁️ 待電腦接收 (${phoneQueue.length})`;
    btn.className = 'sync-pill pending';
  } else {
    btn.textContent = '☁️ 已同步';
    btn.className = 'sync-pill ok';
  }
}

async function pushPhoneQueueToGist() {
  if (!cfg.gistId || !cfg.githubToken) return { ok: false, err: '尚未設定 Gist' };
  const payload = {
    files: {
      'phone_queue.json': {
        content: JSON.stringify({ updated_at: new Date().toISOString(), operations: phoneQueue }, null, 2),
      },
    },
  };
  const resp = await fetch(`${GITHUB_API}/gists/${encodeURIComponent(cfg.gistId.trim())}`, {
    method: 'PATCH',
    headers: ghHeaders(true),
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const d = await resp.json();
      if (d?.message) msg += ` (${d.message})`;
    } catch {}
    return { ok: false, err: msg };
  }
  return { ok: true, err: '' };
}

async function syncCloud(silent = false) {
  if (!cfg.gistId || !cfg.githubToken) {
    if (!silent) toast('請先到「⚙️ 雲端設定」貼上電腦產生的設定碼！');
    return;
  }
  if (syncing) return;
  syncing = true;
  updateHeaderUI();
  try {
    const resp = await fetch(`${GITHUB_API}/gists/${encodeURIComponent(cfg.gistId.trim())}?t=${Date.now()}`, {
      headers: ghHeaders(),
      cache: 'no-store',
    });
    if (!resp.ok) throw new Error(`GitHub HTTP ${resp.status}`);
    const gist = await resp.json();
    const files = gist.files || {};

    // 1. Load pc_state.json
    const psFile = files['pc_state.json'];
    if (psFile && psFile.content) {
      pcState = JSON.parse(psFile.content);
      saveJson(K_STATE, pcState);
      lastSyncAt = pcState.exported_at || '';
    }

    // 2. Merge remote phone_queue.json (in case used on another tab) & prune ops already acked by PC
    const acked = new Set(pcState?.synced_tx_ids || []);
    let mergedMap = new Map();
    const pqFile = files['phone_queue.json'];
    let pqContent = pqFile?.content || '';
    if (pqFile?.truncated && pqFile.raw_url) {
      try {
        const rawResp = await fetch(pqFile.raw_url, { cache: 'no-store' });
        if (rawResp.ok) pqContent = await rawResp.text();
      } catch {}
    }
    if (pqContent) {
      try {
        const parsed = JSON.parse(pqContent);
        for (const op of (parsed.operations || [])) {
          if (op.client_tx_id && !acked.has(op.client_tx_id)) mergedMap.set(op.client_tx_id, op);
        }
      } catch {}
    }
    for (const op of phoneQueue) {
      if (op.client_tx_id && !acked.has(op.client_tx_id)) mergedMap.set(op.client_tx_id, op);
    }
    const nextQueue = Array.from(mergedMap.values());
    const changed = JSON.stringify(nextQueue) !== JSON.stringify(phoneQueue) || (pqFile && (JSON.parse(pqFile.content || '{}').operations || []).length !== nextQueue.length);
    phoneQueue = nextQueue;
    saveJson(K_QUEUE, phoneQueue);

    if (changed) {
      await pushPhoneQueueToGist();
    }

    if (!silent) toast(`✅ 雲端同步成功！最新電腦資料：${lastSyncAt.slice(5, 16)}`);
  } catch (e) {
    if (!silent) toast(`⚠️ 雲端同步失敗（${e.message}），目前維持離線暫存`);
  } finally {
    syncing = false;
    updateHeaderUI();
    render();
  }
}

async function addPhoneOp(action_type, payload, preview) {
  const op = {
    client_tx_id: makeTx(action_type),
    action_type,
    payload,
    preview,
    created_at: new Date().toISOString(),
  };
  phoneQueue.push(op);
  saveJson(K_QUEUE, phoneQueue);
  updateHeaderUI();
  render();
  try {
    const res = await pushPhoneQueueToGist();
    toast(res.ok ? '✅ 已記帳並同步至雲端（回電腦自動入庫）' : `🟠 已暫存手機，上傳失敗：${res.err}`);
  } catch (e) {
    toast(`🟠 已安全暫存手機（${e?.message || '離線中'}），連上網按右上「☁️ 同步」即可上傳`);
  }
}

async function deletePhoneOp(txId) {
  phoneQueue = phoneQueue.filter((o) => o.client_tx_id !== txId);
  saveJson(K_QUEUE, phoneQueue);
  updateHeaderUI();
  render();
  try {
    await pushPhoneQueueToGist();
    toast('🗑️ 已移除該筆手機紀錄並更新雲端');
  } catch {
    toast('🗑️ 已從本機移除');
  }
}

function computeMacroSliderBounds(target) {
  if (!target) return null;
  const targetKcal = Number(target.target_kcal || 0);
  const prot = Number(target.protein_g || 0);
  const curCarbs = Number(target.carbs_g || 0);
  const curFat = Number(target.fat_g || 0);
  const loadType = target.load_type || 'medium_carb';
  const latestWt = Number(pcState?.body_metrics?.[0]?.weight_kg || 74);
  const npKcal = Math.max(0, targetKcal - 4 * prot);
  const minFat = Math.max(45, Math.round(latestWt * 0.65));
  const floorMap = { high_carb: 300, medium_carb: 220, low_carb: 155 };
  const rawMinC = floorMap[loadType] ?? 220;
  const minC = curCarbs > 0 ? Math.min(rawMinC, curCarbs) : rawMinC;
  const maxFat = Math.round(Math.max(minFat, curFat, (npKcal - 4 * minC) / 9) * 10) / 10;
  const maxCarbs = Math.round(Math.max(0, (npKcal - 9 * minFat) / 4) * 10) / 10;
  const effMinCarbs = Math.round(Math.max(0, (npKcal - 9 * maxFat) / 4) * 10) / 10;
  const defFatRaw = loadType === 'high_carb' ? (targetKcal >= 2850 ? 85 : 72) : loadType === 'low_carb' ? 65 : 68;
  const defaultFat = Math.min(maxFat, Math.max(minFat, defFatRaw));
  return { npKcal, minFat, maxFat, minCarbs: effMinCarbs, maxCarbs, defaultFat };
}

function getDayNutrition(dateIso) {
  const rawTarget = pcState?.targets_by_date?.[dateIso] || null;
  let target = rawTarget ? { ...rawTarget } : null;
  if (target) {
    const b = computeMacroSliderBounds(target);
    for (const op of phoneQueue) {
      if (op.action_type === 'macro_split' && op.payload?.target_date === dateIso && b) {
        const chosenFat = op.payload.reset_default ? b.defaultFat : Number(op.payload.fat_g);
        const clamped = Math.round(Math.min(b.maxFat, Math.max(b.minFat, chosenFat)) * 10) / 10;
        target.fat_g = clamped;
        target.carbs_g = Math.round(Math.max(0, (b.npKcal - 9 * clamped) / 4) * 10) / 10;
      }
    }
  }
  const pcMeals = (pcState?.meals_by_date?.[dateIso] || []).map((m) => ({ ...m, _source: 'pc' }));
  const phMeals = [];
  for (const op of phoneQueue) {
    if ((op.action_type === 'manual_meal' || op.action_type === 'preset_log') && op.payload?.meal_date === dateIso && op.preview) {
      phMeals.push({
        id: op.client_tx_id,
        meal_type: op.preview.meal_type,
        logged_time: op.preview.logged_time,
        description: op.preview.description,
        kcal: Number(op.preview.kcal || 0),
        carbs_g: Number(op.preview.carbs_g || 0),
        protein_g: Number(op.preview.protein_g || 0),
        fat_g: Number(op.preview.fat_g || 0),
        dietitian_notes: op.payload.dietitian_notes || '',
        _source: 'phone',
        _txId: op.client_tx_id,
      });
    }
  }
  const allMeals = [...pcMeals, ...phMeals];
  const consumed = allMeals.reduce(
    (acc, m) => ({
      kcal: Math.round((acc.kcal + Number(m.kcal || 0)) * 10) / 10,
      carbs_g: Math.round((acc.carbs_g + Number(m.carbs_g || 0)) * 10) / 10,
      protein_g: Math.round((acc.protein_g + Number(m.protein_g || 0)) * 10) / 10,
      fat_g: Math.round((acc.fat_g + Number(m.fat_g || 0)) * 10) / 10,
    }),
    { kcal: 0, carbs_g: 0, protein_g: 0, fat_g: 0 }
  );
  const remaining = target
    ? {
        kcal: Math.round((target.target_kcal - consumed.kcal) * 10) / 10,
        carbs_g: Math.round((target.carbs_g - consumed.carbs_g) * 10) / 10,
        protein_g: Math.round((target.protein_g - consumed.protein_g) * 10) / 10,
        fat_g: Math.round((target.fat_g - consumed.fat_g) * 10) / 10,
      }
    : null;

  const baseHyd = pcState?.hydration_by_date?.[dateIso] || { water_ml: 0, target_ml: target?.load_type === 'high_carb' ? 3000 : 2500, electrolyte_tabs: 0 };
  let water_ml = Number(baseHyd.water_ml || 0);
  let electrolyte_tabs = Number(baseHyd.electrolyte_tabs || 0);
  for (const op of phoneQueue) {
    if (op.action_type === 'hydration_delta' && op.payload?.hydration_date === dateIso) {
      water_ml += Number(op.payload.delta_ml || 0);
      electrolyte_tabs += Number(op.payload.delta_electrolyte || 0);
    }
  }
  return { target, meals: allMeals, consumed, remaining, hydration: { water_ml, target_ml: baseHyd.target_ml || 2500, electrolyte_tabs } };
}

async function makeSyncThumbBase64(dataUrl) {
  if (!dataUrl) return '';
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve('');
    img.onload = () => {
      let w = img.width, h = img.height, max = 640;
      if (w > max || h > max) {
        if (w >= h) { h = Math.round((h * max) / w); w = max; }
        else { w = Math.round((w * max) / h); h = max; }
      }
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      const outUrl = c.toDataURL('image/jpeg', 0.68);
      resolve(outUrl.split(',')[1] || '');
    };
    img.src = dataUrl;
  });
}

async function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('圖片讀取失敗'));
    r.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('圖片格式不支援'));
      img.onload = () => {
        let w = img.width, h = img.height, max = 1024;
        if (w > max || h > max) {
          if (w >= h) { h = Math.round((h * max) / w); w = max; }
          else { w = Math.round((w * max) / h); h = max; }
        }
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = c.toDataURL('image/jpeg', 0.82);
        resolve({ dataUrl, base64: dataUrl.split(',')[1] });
      };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  });
}

async function callGemini(body) {
  if (!cfg.geminiKey) throw new Error('尚未填入 Gemini API Key（請到「⚙️ 雲端設定」）');
  let lastErr = '';
  for (const model of MODELS) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(cfg.geminiKey.trim())}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      );
      if (resp.ok) {
        const d = await resp.json();
        const txt = d?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (txt) return { text: txt.trim(), model };
      }
      lastErr = `${model} HTTP ${resp.status}`;
    } catch (e) {
      lastErr = `${model}: ${e.message}`;
    }
  }
  throw new Error(lastErr || '無法連線 Gemini');
}

// --- Meal Photo & Vision AI ---
async function onPickMealPhoto(file) {
  if (!file) return;
  try {
    const res = await resizeImage(file);
    mealForm.imgDataUrl = res.dataUrl;
    mealForm.imgBase64 = res.base64;
    render();
  } catch (e) {
    toast(e.message);
  }
}

async function estimateMealWithAI() {
  if (!mealForm.imgBase64 && !mealForm.description.trim()) {
    toast('請先拍食物照，或至少輸入餐點名稱！');
    return;
  }
  mealForm.estimating = true;
  render();
  try {
    const known = [];
    if (mealForm.kcal) known.push(`熱量=${mealForm.kcal} kcal`);
    if (mealForm.carbs_g) known.push(`碳水=${mealForm.carbs_g} g`);
    if (mealForm.protein_g) known.push(`蛋白質=${mealForm.protein_g} g`);
    if (mealForm.fat_g) known.push(`脂肪=${mealForm.fat_g} g`);

    const prompt = `你是客觀中性的台灣運動營養師（手機端初估；同步回電腦後會再看原圖覆核），服務一位備戰 113 鐵人三項的選手。
請分析這份餐點（餐次：${mealForm.meal_type}，選手備註：${mealForm.description || '無'}，選手已確認數值：${known.join('、') || '無'}）。
嚴格客觀規則（絕不可為了怕低估而憑空灌油！）：
1. 若選手有提供包裝標示（例如 40/2/5）或明確說沒喝湯／清湯自煮，必須嚴格尊重，不可額外灌入 10g 烹調油！
2. 沒寫「五花肉／培根／美乃滋／沙茶」時，一律以中性一般瘦肉片／清澈和風醬／醬油估算，絕不腦補最油版本！
3. 台灣常見食物校準基準：麵條只寫克數預設「乾重」(100g≈350kcal/C72/P12/F1.2)；雞胸預設「生鮮去皮」(100g≈110kcal/P23/F1.5)；自煮小豆皮預設「風乾非油炸」(18g≈75kcal/P8.5/F3.5)；迷你小可頌~30g(≈130kcal/F7)；無糖豆漿豆花1小碗僅約105kcal/P7.5/F3.5；清湯小火鍋(沒喝湯、薄肉片+少料+菜)整鍋約380–440kcal/F16–22g；和風醬1茶匙僅~0.5–1g油。
4. 請只回傳合法 JSON：
{
  "description": "簡短精準的中文餐點名稱",
  "kcal": 550,
  "carbs_g": 65,
  "protein_g": 32,
  "fat_g": 16,
  "items": [{"name": "白飯一碗", "kcal": 280, "carbs_g": 60, "protein_g": 5, "fat_g": 0.5}],
  "dietitian_notes": "給選手的 1 句實用控油／補蛋白提醒"
}`;

    const parts = [{ text: prompt }];
    if (mealForm.imgBase64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: mealForm.imgBase64 } });

    const { text, model } = await callGemini({
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.25, responseMimeType: 'application/json' },
    });
    const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(cleaned);

    if (!mealForm.description.trim() && parsed.description) mealForm.description = parsed.description;
    if (!mealForm.kcal && parsed.kcal != null) mealForm.kcal = String(Math.round(parsed.kcal));
    if (!mealForm.carbs_g && parsed.carbs_g != null) mealForm.carbs_g = String(Math.round(parsed.carbs_g * 10) / 10);
    if (!mealForm.protein_g && parsed.protein_g != null) mealForm.protein_g = String(Math.round(parsed.protein_g * 10) / 10);
    if (!mealForm.fat_g && parsed.fat_g != null) mealForm.fat_g = String(Math.round(parsed.fat_g * 10) / 10);
    mealForm.aiItems = Array.isArray(parsed.items) ? parsed.items : [];
    mealForm.notes = `${parsed.dietitian_notes || ''}（${model} 估算）`.trim();
    mealForm.usedAi = true;
    toast(`✅ AI 估算完成（${model}）！確認數字後按「確認記帳」`);
  } catch (e) {
    toast(`⚠️ AI 估算失敗：${e.message}`);
  } finally {
    mealForm.estimating = false;
    render();
  }
}

function applyBanquetPreset(idx) {
  const b = BANQUET_PRESETS[idx];
  if (!b) return;
  mealForm.description = b.desc;
  mealForm.kcal = b.kcal;
  mealForm.carbs_g = b.c;
  mealForm.protein_g = b.p;
  mealForm.fat_g = b.f;
  mealForm.notes = b.note;
  mealForm.usedAi = true;
  render();
  toast(`✅ 已帶入「${b.label}」粗估，可直接按「確認記帳」或微調！`);
}

async function saveMealFromForm() {
  const hasAnyNum = Boolean(
    String(mealForm.kcal).trim() ||
    String(mealForm.carbs_g).trim() ||
    String(mealForm.protein_g).trim() ||
    String(mealForm.fat_g).trim()
  );

  // Guard against accidental 0-kcal logs when user typed food name without tapping AI estimate first!
  if (!hasAnyNum) {
    if (!mealForm.imgBase64 && !mealForm.description.trim()) {
      toast('請先拍照、輸入餐點名稱，或點選合菜快速粗估！');
      return;
    }
    toast('🤖 偵測到你沒填熱量，先自動幫你用 AI 估算...');
    await estimateMealWithAI();
    return;
  }

  const k = parseFloat(mealForm.kcal);
  const c = parseFloat(mealForm.carbs_g || '0');
  const p = parseFloat(mealForm.protein_g || '0');
  const f = parseFloat(mealForm.fat_g || '0');
  const finalK = Number.isNaN(k) ? Math.round((Number.isNaN(c) ? 0 : c) * 4 + (Number.isNaN(p) ? 0 : p) * 4 + (Number.isNaN(f) ? 0 : f) * 9) : k;
  const desc = mealForm.description.trim() || `${mealForm.meal_type}（手機紀錄）`;
  const hm = nowHm();
  const src = mealForm.usedAi ? 'ai_estimate' : 'user';
  const syncPhotoB64 = mealForm.imgDataUrl ? await makeSyncThumbBase64(mealForm.imgDataUrl) : '';
  await addPhoneOp(
    'manual_meal',
    {
      meal_date: selectedDate,
      meal_type: mealForm.meal_type,
      logged_time: hm,
      context: mealForm.usedAi ? '手機 AI 初估（待電腦二次覆核）' : '手機手動記帳同步',
      description: desc,
      kcal: finalK,
      carbs_g: Number.isNaN(c) ? 0 : c,
      protein_g: Number.isNaN(p) ? 0 : p,
      fat_g: Number.isNaN(f) ? 0 : f,
      kcal_source: src,
      carbs_source: src,
      protein_source: src,
      fat_source: src,
      image_base64: syncPhotoB64 || undefined,
      dietitian_notes: mealForm.notes || '手機隨身記帳並自動雲端接力同步',
    },
    {
      meal_date: selectedDate,
      meal_type: mealForm.meal_type,
      logged_time: hm,
      description: desc,
      kcal: finalK,
      carbs_g: Number.isNaN(c) ? 0 : c,
      protein_g: Number.isNaN(p) ? 0 : p,
      fat_g: Number.isNaN(f) ? 0 : f,
    }
  );
  mealForm = { meal_type: mealForm.meal_type, description: '', kcal: '', carbs_g: '', protein_g: '', fat_g: '', notes: '', aiItems: [], imgDataUrl: '', imgBase64: '', estimating: false, usedAi: false };
  render();
}

// --- Preset Modal ---
function openPresetModal(presetId) {
  const p = (pcState?.presets || []).find((x) => x.id === presetId);
  if (!p) return;
  activePreset = p;
  presetAmt = Number(p.base_amount || 100);
  presetMealType = p.default_meal_type || '午餐';
  renderPresetModal();
  document.getElementById('presetModal').classList.add('open');
}
function closePresetModal() {
  document.getElementById('presetModal').classList.remove('open');
  activePreset = null;
}
function renderPresetModal() {
  if (!activePreset) return;
  const p = activePreset;
  const base = Number(p.base_amount || 1);
  const unit = p.unit || '份';
  const ratio = (Number(presetAmt) || 0) / base;
  const k = Math.round(p.kcal * ratio * 10) / 10;
  const c = Math.round(p.carbs_g * ratio * 10) / 10;
  const pr = Math.round(p.protein_g * ratio * 10) / 10;
  const f = Math.round(p.fat_g * ratio * 10) / 10;
  const isWeight = ['g', 'ml', '克', '毫升'].includes(unit.toLowerCase());
  const quickVals = isWeight ? [50, 80, 100, 150, 200, 250] : [0.5, 1, 1.5, 2, 3];

  document.getElementById('presetSheet').innerHTML = `
    <div class="card-title" style="margin-bottom:2px;">
      <span>⚡ ${esc(p.name)}</span>
      <button class="pill" onclick="closePresetModal()">關閉</button>
    </div>
    <div class="alert alert-info" style="font-size:0.78rem;">
      基準定義：每 <strong>${base}${esc(unit)}</strong> = ${p.kcal} kcal（C ${p.carbs_g}g / P ${p.protein_g}g / F ${p.fat_g}g）
      ${p.portion_desc ? `<br/>📏 ${esc(p.portion_desc)}` : ''}
    </div>
    <div class="row wrap">
      ${MEAL_TYPES.map((mt) => `<button class="pill ${presetMealType === mt ? 'active' : ''}" onclick="presetMealType='${mt}';renderPresetModal()">${mt}</button>`).join('')}
    </div>
    <div>
      <label class="field">實際攝取量（單位：${esc(unit)}）</label>
      <input type="number" step="any" value="${presetAmt}" oninput="presetAmt=parseFloat(this.value)||0;renderPresetModal()" />
    </div>
    <div class="row wrap">
      ${quickVals.map((v) => `<button class="pill" onclick="presetAmt=${v};renderPresetModal()">${v}${esc(unit)}</button>`).join('')}
    </div>
    <div class="alert alert-ok">
      換算結果（${presetAmt}${esc(unit)}）：<strong>${k} kcal</strong> ｜ C ${c}g ｜ P ${pr}g ｜ F ${f}g
    </div>
    <button class="btn btn-ok" onclick="confirmPresetLog()">✅ 確認寫入並同步雲端</button>
  `;
}
async function confirmPresetLog() {
  if (!activePreset || presetAmt <= 0) return;
  const p = activePreset;
  const base = Number(p.base_amount || 1);
  const unit = p.unit || '份';
  const ratio = presetAmt / base;
  const hm = nowHm();
  closePresetModal();
  await addPhoneOp(
    'preset_log',
    { meal_date: selectedDate, meal_type: presetMealType, logged_time: hm, preset_id: p.id, amount: presetAmt },
    {
      meal_date: selectedDate,
      meal_type: presetMealType,
      logged_time: hm,
      description: `${p.name} ${presetAmt}${unit}`,
      kcal: Math.round(p.kcal * ratio * 10) / 10,
      carbs_g: Math.round(p.carbs_g * ratio * 10) / 10,
      protein_g: Math.round(p.protein_g * ratio * 10) / 10,
      fat_g: Math.round(p.fat_g * ratio * 10) / 10,
    }
  );
}

// --- Hydration, Macro Split & Weight ---
function onMacroSliderInput(val, consumedC, consumedF) {
  const fat = parseFloat(val);
  macroSliderDraftFat = fat;
  const nut = getDayNutrition(selectedDate);
  const b = computeMacroSliderBounds(nut.target);
  if (!b) return;
  const carbs = Math.round(Math.max(0, (b.npKcal - 9 * fat) / 4) * 10) / 10;
  const remC = Math.round((carbs - consumedC) * 10) / 10;
  const remF = Math.round((fat - consumedF) * 10) / 10;
  const elC = document.getElementById('msPreviewC');
  const elF = document.getElementById('msPreviewF');
  if (elC) elC.textContent = `🍚 碳水 ${carbs}g（剩 ${remC}g）`;
  if (elF) elF.textContent = `🥑 脂肪 ${fat}g（剩 ${remF}g）`;
}

async function applyMobileMacroSplit(resetDefault = false) {
  const nut = getDayNutrition(selectedDate);
  if (!nut.target) return;
  const b = computeMacroSliderBounds(nut.target);
  if (!b) return;
  const chosenFat = resetDefault ? b.defaultFat : (macroSliderDraftFat ?? nut.target.fat_g);
  const clamped = Math.round(Math.min(b.maxFat, Math.max(b.minFat, chosenFat)) * 10) / 10;
  macroSliderDraftFat = clamped;
  await addPhoneOp('macro_split', { target_date: selectedDate, fat_g: clamped, reset_default: resetDefault }, null);
}

async function logHydration(deltaMl, deltaElec) {
  await addPhoneOp('hydration_delta', { hydration_date: selectedDate, delta_ml: deltaMl, delta_electrolyte: deltaElec }, null);
}
async function logScaleWeight() {
  const w = parseFloat(weightVal);
  if (Number.isNaN(w) || w < 35 || w > 180) {
    toast('請輸入正確體重（例如 73.8）');
    return;
  }
  await addPhoneOp('scale_weight', { measured_date: weightDate, weight_kg: w, notes: weightNote.trim() || '手機端體重計打卡' }, null);
  weightVal = '';
  weightNote = '';
  render();
}

// --- Chat with 5-Coach Team ---
async function onPickChatPhoto(file) {
  if (!file) return;
  try {
    chatImg = await resizeImage(file);
    render();
  } catch (e) {
    toast(e.message);
  }
}
async function sendChat(overrideText) {
  const txt = (overrideText ?? chatInput).trim();
  if (!txt && !chatImg) return;
  if (!cfg.geminiKey) {
    toast('請先到「⚙️ 雲端設定」貼上設定碼！');
    return;
  }
  const imgNow = chatImg;
  chatImg = null;
  if (!overrideText) chatInput = '';
  chatHistory.push({ role: 'user', text: txt || '（附上照片請教練幫我看一下）', img: imgNow?.dataUrl || null, time: nowHm() });
  saveJson(K_CHAT, chatHistory.slice(-24));
  chatSending = true;
  render();

  try {
    const todayNut = getDayNutrition(todayIso());
    let liveAddon = `\n\n## 手機端今日 (${todayIso()}) 即時最新飲食狀態`;
    if (todayNut.target) {
      liveAddon += `\n- 目標：${todayNut.target.target_kcal} kcal（C ${todayNut.target.carbs_g}g / P ${todayNut.target.protein_g}g / F ${todayNut.target.fat_g}g）`;
      liveAddon += `\n- 已吃（含手機剛記的餐）：${todayNut.consumed.kcal} kcal（C ${todayNut.consumed.carbs_g}g / P ${todayNut.consumed.protein_g}g / F ${todayNut.consumed.fat_g}g）`;
      liveAddon += `\n- 目前剩餘：${todayNut.remaining.kcal} kcal（C ${todayNut.remaining.carbs_g}g / P ${todayNut.remaining.protein_g}g / F ${todayNut.remaining.fat_g}g）`;
    }
    if (todayNut.meals.length > 0) {
      liveAddon += `\n- 今日已記明細：` + todayNut.meals.map((m) => `${m.meal_type} ${m.description}(${m.kcal}kcal, P${m.protein_g}g, F${m.fat_g}g)`).join('；');
    }

    const sys = `你是「FORCE 蘭陽 113 五人三鐵教練團」（🏃跑步、🚴單車、🏊游泳、🏋️肌力體能、🥗運動營養）的隨身行動顧問。
請根據下方最新隨身記憶與今日即時飲食狀態回答（繁體中文、口語實用、零幻覺、手機好讀）：\n\n${pcState?.coach_memory_md || '（尚未同步電腦記憶）'}${liveAddon}`;

    const contents = chatHistory.slice(-8).map((m) => {
      const parts = [{ text: m.text }];
      if (m.img && m.img.includes(',')) parts.push({ inline_data: { mime_type: 'image/jpeg', data: m.img.split(',')[1] } });
      return { role: m.role, parts };
    });

    const { text, model } = await callGemini({
      systemInstruction: { parts: [{ text: sys }] },
      contents,
      generationConfig: { temperature: 0.4 },
    });
    chatHistory.push({ role: 'model', text, time: nowHm(), model });
  } catch (e) {
    chatHistory.push({ role: 'model', text: `⚠️ 暫時無法連線 Gemini（${e.message}）。請確認手機 4G/5G 網路與 API Key！`, time: nowHm() });
  } finally {
    saveJson(K_CHAT, chatHistory.slice(-24));
    chatSending = false;
    render();
  }
}

// --- Settings ---
function applyQuickBundle() {
  const raw = document.getElementById('bundleInp')?.value.trim();
  if (!raw) { toast('請先貼上從電腦複製的設定碼'); return; }
  try {
    const obj = JSON.parse(raw);
    if (!obj.gistId || !obj.githubToken) throw new Error('格式缺少 gistId 或 githubToken');
    cfg = {
      gistId: String(obj.gistId).trim(),
      githubToken: String(obj.githubToken).trim(),
      geminiKey: String(obj.geminiKey || cfg.geminiKey || '').trim(),
    };
    saveJson(K_CFG, cfg);
    toast('✅ 1 秒綁定完成！正在拉取電腦最新資料...');
    syncCloud(false);
    setTab('nutrition');
  } catch (e) {
    toast(`❌ 設定碼格式不正確（${e.message}）`);
  }
}

function saveManualSettings() {
  cfg = {
    gistId: document.getElementById('gistInp').value.trim(),
    githubToken: document.getElementById('ghTokInp').value.trim(),
    geminiKey: document.getElementById('gemKeyInp').value.trim(),
  };
  saveJson(K_CFG, cfg);
  toast('✅ 設定已儲存在本手機！正在同步...');
  syncCloud(false);
}

// --- Tab Rendering ---
function setTab(t) {
  activeTab = t;
  ['nutrition', 'chat', 'plan', 'settings'].forEach((k) => {
    document.getElementById(`nav-${k}`).classList.toggle('active', k === t);
  });
  render();
}

function renderBar(label, cur, max, unit, color) {
  const pct = max ? Math.min(100, Math.round((cur / max) * 100)) : 0;
  const rem = max != null ? Math.round((max - cur) * 10) / 10 : null;
  const over = max != null && cur > max;
  return `
    <div class="bar-wrap">
      <div class="bar-head">
        <span><strong>${label}</strong>：${cur}${unit} / ${max ?? '—'}${unit}</span>
        <span style="font-weight:800;color:${over ? '#dc2626' : '#0369a1'}">${rem == null ? '' : over ? `超標 ${Math.abs(rem)}${unit}` : `剩 ${rem}${unit}`}</span>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${over ? '#dc2626' : color}"></div></div>
    </div>`;
}

function renderNutritionTab() {
  const nut = getDayNutrition(selectedDate);
  const t = nut.target;
  const fatPct = t && t.fat_g ? nut.consumed.fat_g / t.fat_g : 0;
  const presets = pcState?.presets || [];

  return `
    ${!pcState ? `<div class="alert alert-warn">👋 尚未同步過電腦資料！請先點下方「<strong>⚙️ 雲端設定</strong>」貼上從電腦複製的 1 秒設定碼。</div>` : ''}

    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <button class="pill" onclick="selectedDate=shiftDate(selectedDate,-1);render()">◀ 前一天</button>
        <div style="text-align:center;">
          <strong style="font-size:0.95rem;">${selectedDate}</strong>
          ${selectedDate !== todayIso() ? `<button class="pill" style="margin-left:4px;padding:2px 7px;font-size:0.7rem;" onclick="selectedDate=todayIso();render()">回今天</button>` : ''}
          <div style="font-size:0.74rem;color:var(--sub);">${t ? `${esc(t.weekday)} · ${esc(t.load_label)}` : '尚未排定該日營養目標'}</div>
        </div>
        <button class="pill" onclick="selectedDate=shiftDate(selectedDate,1);render()">後一天 ▶</button>
      </div>

      ${renderBar('🔥 熱量', nut.consumed.kcal, t?.target_kcal, ' kcal', '#0284c7')}
      ${renderBar('🍚 碳水', nut.consumed.carbs_g, t?.carbs_g, 'g', '#0ea5e9')}
      ${renderBar('🍗 蛋白', nut.consumed.protein_g, t?.protein_g, 'g', '#16a34a')}
      ${renderBar('🥑 脂肪上限', nut.consumed.fat_g, t?.fat_g, 'g', fatPct >= 0.8 ? '#f59e0b' : '#64748b')}

      ${t ? (() => {
        const b = computeMacroSliderBounds(t);
        const curFat = Math.min(b.maxFat, Math.max(b.minFat, macroSliderDraftFat ?? t.fat_g));
        const prevC = Math.round(Math.max(0, (b.npKcal - 9 * curFat) / 4) * 10) / 10;
        const remC = Math.round((prevC - nut.consumed.carbs_g) * 10) / 10;
        const remF = Math.round((curFat - nut.consumed.fat_g) * 10) / 10;
        return `
          <div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);">
            <div class="row wrap" style="justify-content:space-between;">
              <button class="pill" style="font-size:0.74rem;" onclick="macroSliderOpen=!macroSliderOpen;macroSliderDraftFat=null;render()">🎚️ 碳水 ⇄ 脂肪互換（${macroSliderOpen ? '收合' : '微調'}）</button>
              <span style="font-size:0.7rem;color:var(--sub);">🔒 鎖定 ${t.target_kcal} kcal · P ${t.protein_g}g</span>
            </div>
            ${macroSliderOpen ? `
              <div style="margin-top:8px;background:var(--muted);padding:9px 10px;border-radius:10px;font-size:0.76rem;">
                <div class="row" style="justify-content:space-between;font-weight:800;margin-bottom:4px;">
                  <span id="msPreviewC" style="color:#0284c7;">🍚 碳水 ${prevC}g（剩 ${remC}g）</span>
                  <span id="msPreviewF" style="color:#4f46e5;">🥑 脂肪 ${curFat}g（剩 ${remF}g）</span>
                </div>
                <input type="range" min="${b.minFat}" max="${b.maxFat}" step="1" value="${curFat}" oninput="onMacroSliderInput(this.value,${nut.consumed.carbs_g},${nut.consumed.fat_g})" style="width:100%;accent-color:#0284c7;" />
                <div class="row" style="justify-content:space-between;font-size:0.68rem;color:var(--sub);margin-top:2px;">
                  <span>⬅️ 高碳低脂（脂保底 ${b.minFat}g）</span>
                  <span>外食緩衝（碳保底 ${b.minCarbs}g）➡️</span>
                </div>
                <div class="row" style="margin-top:8px;">
                  <button class="btn btn-primary" style="flex:1;padding:7px 10px;font-size:0.78rem;" onclick="applyMobileMacroSplit(false)">✅ 套用為今日目標</button>
                  <button class="btn btn-sub" style="padding:7px 10px;font-size:0.74rem;" onclick="applyMobileMacroSplit(true)">↩️ 預設</button>
                </div>
              </div>` : ''}
          </div>`;
      })() : ''}

      ${fatPct > 1 ? `<div class="alert alert-warn" style="margin-top:6px;">⚠️ 今日脂肪已達上限！下一餐建議切回 0 油或極低脂（雞胸肉、無糖豆漿、白飯、燙青菜）。</div>` : ''}

      <div class="row wrap" style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);justify-content:space-between;">
        <span style="font-size:0.8rem;">💧 喝水：<strong>${nut.hydration.water_ml}</strong> / ${nut.hydration.target_ml} ml ｜ 電解質 <strong>${nut.hydration.electrolyte_tabs}</strong> 錠</span>
        <div class="row" style="gap:5px;">
          <button class="pill" onclick="logHydration(250,0)">+250ml</button>
          <button class="pill" onclick="logHydration(500,0)">+500ml</button>
          <button class="pill" onclick="logHydration(0,1)">+1錠</button>
        </div>
      </div>
    </div>

    <!-- Photo + AI Meal Estimator -->
    <div class="card">
      <div class="card-title"><span>📷 拍照 ＋ AI 當場估算記帳</span><span class="badge b-blue">4G/5G 直連 Gemini</span></div>
      <div class="row wrap" style="margin-bottom:8px;">
        ${MEAL_TYPES.map((mt) => `<button class="pill ${mealForm.meal_type === mt ? 'active' : ''}" onclick="mealForm.meal_type='${mt}';render()">${mt}</button>`).join('')}
      </div>
      <div class="row" style="margin-bottom:8px;">
        <label class="pill" style="flex:1;text-align:center;"><input type="file" accept="image/*" capture="environment" style="display:none" onchange="onPickMealPhoto(this.files[0]);this.value=''" />📷 拍食物照</label>
        <label class="pill" style="flex:1;text-align:center;"><input type="file" accept="image/*" style="display:none" onchange="onPickMealPhoto(this.files[0]);this.value=''" />🖼️ 選相簿</label>
      </div>
      ${mealForm.imgDataUrl ? `
        <div class="row" style="margin-bottom:8px;background:var(--muted);padding:6px;border-radius:10px;">
          <img src="${mealForm.imgDataUrl}" style="height:56px;border-radius:8px;" />
          <span style="flex:1;font-size:0.78rem;color:var(--sub);">已附餐點照，按下方「AI 估營養素」自動辨識！</span>
          <button class="btn-danger" onclick="mealForm.imgDataUrl='';mealForm.imgBase64='';render()">移除</button>
        </div>` : ''}
      <div style="margin-bottom:8px;">
        <label class="field">餐點名稱／口語描述（免拍照也能純打字讓 AI 估！例：一顆司康、或合菜吃了半碗飯＋兩塊魚＋青菜）</label>
        <input value="${esc(mealForm.description)}" oninput="mealForm.description=this.value" placeholder="拍照可留空；沒拍照直接打字就能按 AI 估算！" />
      </div>
      <div style="margin-bottom:8px;">
        <div style="font-size:0.72rem;color:var(--sub);margin-bottom:4px;font-weight:700;">🍻 聚餐／合菜沒拍照？1 鍵套用粗估（誤差交給整週累計吸收）：</div>
        <div class="row wrap" style="gap:5px;">
          ${BANQUET_PRESETS.map((b, idx) => `<button class="pill" style="font-size:0.72rem;padding:5px 8px;" onclick="applyBanquetPreset(${idx})">${esc(b.label)}</button>`).join('')}
        </div>
      </div>
      <div class="grid4" style="margin-bottom:8px;">
        <div><label class="field">熱量 kcal</label><input type="number" step="any" value="${esc(mealForm.kcal)}" oninput="mealForm.kcal=this.value" placeholder="留空AI估" /></div>
        <div><label class="field">碳水 g</label><input type="number" step="any" value="${esc(mealForm.carbs_g)}" oninput="mealForm.carbs_g=this.value" placeholder="留空AI估" /></div>
        <div><label class="field">蛋白 g</label><input type="number" step="any" value="${esc(mealForm.protein_g)}" oninput="mealForm.protein_g=this.value" placeholder="留空AI估" /></div>
        <div><label class="field">脂肪 g</label><input type="number" step="any" value="${esc(mealForm.fat_g)}" oninput="mealForm.fat_g=this.value" placeholder="留空AI估" /></div>
      </div>
      ${mealForm.aiItems.length ? `
        <div class="alert alert-info" style="margin-bottom:8px;font-size:0.76rem;">
          <strong>🤖 AI 拆解明細：</strong><br/>
          ${mealForm.aiItems.map((it) => `• ${esc(it.name)}：${it.kcal} kcal (C${it.carbs_g}/P${it.protein_g}/F${it.fat_g})`).join('<br/>')}
          ${mealForm.notes ? `<div style="margin-top:4px;color:#0f172a;">🥗 ${esc(mealForm.notes)}</div>` : ''}
        </div>` : ''}
      <div class="row">
        <button class="btn btn-primary" style="flex:1;" ${mealForm.estimating ? 'disabled' : ''} onclick="estimateMealWithAI()">${mealForm.estimating ? '🤖 AI 估算中...' : '🤖 AI 估算（拍或打字）'}</button>
        <button class="btn btn-ok" style="flex:1;" ${mealForm.estimating ? 'disabled' : ''} onclick="saveMealFromForm()">✅ 確認記帳</button>
      </div>
    </div>

    <!-- Staple Presets -->
    <div class="card">
      <div class="card-title"><span>⚡ 原型食物快捷庫（點選填克數）</span><span style="font-size:0.74rem;color:var(--sub);">共 ${presets.length} 項</span></div>
      ${presets.length ? `
        <div class="preset-grid">
          ${presets.map((p) => `
            <button class="preset-btn" onclick="openPresetModal(${p.id})">
              <strong>${esc(p.name)}</strong>
              <span>每 ${p.base_amount}${esc(p.unit)} · ${p.kcal}kcal · P${p.protein_g}g</span>
            </button>`).join('')}
        </div>` : `<div style="font-size:0.8rem;color:var(--sub);">尚未同步電腦的原型食物庫，請先完成「⚙️ 雲端設定」。</div>`}
    </div>

    <!-- Logged Meals List -->
    <div class="card">
      <div class="card-title"><span>📋 ${selectedDate} 飲食明細（${nut.meals.length} 筆）</span></div>
      ${nut.meals.length ? nut.meals.map((m) => `
        <div class="meal-item">
          <div class="row" style="justify-content:space-between;margin-bottom:3px;">
            <strong>${esc(m.meal_type)}｜${esc(m.description)}</strong>
            ${m._source === 'phone'
              ? `<div class="row" style="gap:4px;"><span class="badge b-amber">☁️ 手機記帳</span><button class="btn-danger" onclick="deletePhoneOp('${m._txId}')">刪</button></div>`
              : `<span class="badge b-green">✅ 電腦已入庫</span>`}
          </div>
          <div style="font-size:0.78rem;color:var(--sub);">
            ${m.logged_time ? `${esc(m.logged_time)} · ` : ''}<strong>${m.kcal} kcal</strong> ｜ C ${m.carbs_g}g ｜ P ${m.protein_g}g ｜ F ${m.fat_g}g
          </div>
          ${m.dietitian_notes ? `<div style="font-size:0.74rem;color:#334155;margin-top:3px;">🥗 ${esc(m.dietitian_notes)}</div>` : ''}
        </div>`).join('') : `<div style="font-size:0.8rem;color:var(--sub);">這天還沒有飲食紀錄。</div>`}
    </div>
  `;
}

function renderChatTab() {
  return `
    <div class="card">
      <div class="card-title">
        <span>💬 隨身問五人教練團（帶即時記憶）</span>
        ${chatHistory.length ? `<button class="pill" onclick="chatHistory=[];saveJson(K_CHAT,[]);render()">🗑️ 新對話</button>` : ''}
      </div>
      <div style="font-size:0.76rem;color:var(--sub);margin-bottom:8px;">
        🧠 自動帶入你的 Contend 3 S 號、跨高 77cm、FTP 189W、InBody 570、本週課表，以及<strong>剛才在飲食頁記的所有餐點與剩餘額度</strong>！
      </div>
      <div class="row wrap" style="margin-bottom:8px;">
        ${QUICK_PROMPTS.map((q, idx) => `<button class="pill" style="font-size:0.74rem;" onclick="chatInput=QUICK_PROMPTS[${idx}].text;render()">${esc(q.label)}</button>`).join('')}
      </div>
      <div class="chat-feed" id="chatFeed">
        ${chatHistory.length ? chatHistory.map((m) => `
          <div class="msg ${m.role}">
            ${m.img ? `<img src="${m.img}" />` : ''}
            <div>${esc(m.text)}</div>
            <div class="meta">${esc(m.time || '')}${m.model ? ` · ${esc(m.model)}` : ''}</div>
          </div>`).join('') : `<div style="text-align:center;color:var(--sub);padding:26px 10px;font-size:0.84rem;">🚴‍♂️🏃‍♂️🏊‍♂️🏋️‍♂️🥗<br/><br/>隨時拍迪卡儂配件、拍便當、或直接問今天剩下的蛋白／脂肪怎麼收尾！</div>`}
        ${chatSending ? `<div class="msg model">🧠 教練團正在對照你的個人數據與今日額度思考中...</div>` : ''}
      </div>
      ${chatImg ? `
        <div class="row" style="margin-top:8px;background:var(--muted);padding:6px;border-radius:10px;">
          <img src="${chatImg.dataUrl}" style="height:44px;border-radius:6px;" />
          <span style="flex:1;font-size:0.76rem;color:var(--sub);">已附圖，直接打字或送出即可看圖回答</span>
          <button class="btn-danger" onclick="chatImg=null;render()">移除</button>
        </div>` : ''}
      <div class="row" style="margin-top:8px;">
        <label class="pill" style="flex:1;text-align:center;"><input type="file" accept="image/*" capture="environment" style="display:none" onchange="onPickChatPhoto(this.files[0]);this.value=''" />📷 拍照問教練</label>
        <label class="pill" style="flex:1;text-align:center;"><input type="file" accept="image/*" style="display:none" onchange="onPickChatPhoto(this.files[0]);this.value=''" />🖼️ 選相簿</label>
      </div>
      <div class="row" style="margin-top:6px;">
        <textarea rows="2" placeholder="輸入問題..." oninput="chatInput=this.value">${esc(chatInput)}</textarea>
        <button class="btn btn-primary" style="height:56px;white-space:nowrap;" ${chatSending ? 'disabled' : ''} onclick="sendChat()">送出</button>
      </div>
    </div>
  `;
}

function renderPlanTab() {
  const plans = pcState?.training_plans || [];
  const bodies = pcState?.body_metrics || [];
  const phWeights = phoneQueue.filter((o) => o.action_type === 'scale_weight');
  const today = todayIso();

  return `
    <div class="card">
      <div class="card-title"><span>⚖️ 快速記體重（自動同步回電腦趨勢圖）</span></div>
      <div class="grid2" style="margin-bottom:8px;">
        <div><label class="field">日期</label><input type="date" value="${weightDate}" oninput="weightDate=this.value" /></div>
        <div><label class="field">體重 (kg)</label><input type="number" step="0.1" value="${esc(weightVal)}" oninput="weightVal=this.value" placeholder="例：73.8" /></div>
      </div>
      <div class="row">
        <input value="${esc(weightNote)}" oninput="weightNote=this.value" placeholder="備註（選填：如晨起空腹）" />
        <button class="btn btn-primary" style="white-space:nowrap;" onclick="logScaleWeight()">記錄體重</button>
      </div>
      ${phWeights.length ? `<div style="margin-top:8px;font-size:0.78rem;color:#92400e;">☁️ 手機待電腦接收體重：${phWeights.map((w) => `${w.payload.measured_date} ${w.payload.weight_kg}kg`).join('、')}</div>` : ''}
      ${bodies.length ? `
        <div style="margin-top:8px;font-size:0.78rem;color:var(--sub);">
          最近紀錄：${bodies.slice(0, 5).map((b) => `<strong>${b.measured_date}</strong> ${b.weight_kg}kg${b.source === 'inbody' ? ` (InBody ${b.body_fat_pct}%)` : ''}`).join(' ｜ ')}
        </div>` : ''}
    </div>

    <div class="card">
      <div class="card-title"><span>📅 近期訓練課表（電腦同步）</span></div>
      ${plans.length ? plans.map((p) => `
        <div class="meal-item" style="${p.plan_date === today ? 'border-color:#0284c7;background:#f0f9ff;' : ''}">
          <div class="row" style="justify-content:space-between;">
            <strong>${p.plan_date} (${esc(p.weekday)}) ${p.plan_date === today ? '⭐今天' : ''}</strong>
            <span class="badge ${p.status === 'completed' ? 'b-green' : 'b-blue'}">${p.status === 'completed' ? '已完成' : '預排'}</span>
          </div>
          <div style="font-weight:700;font-size:0.84rem;margin:3px 0;">${esc(p.module_name)}</div>
          <div style="font-size:0.77rem;color:var(--sub);line-height:1.45;">${esc(p.description || '')}</div>
        </div>`).join('') : `<div style="font-size:0.8rem;color:var(--sub);">尚未同步課表資料。</div>`}
    </div>

    <div class="card">
      <details>
        <summary style="cursor:pointer;font-weight:800;font-size:0.86rem;">🧠 查看完整隨身記憶（飛航模式也能查 Contend 3 規格／迪卡儂清單）</summary>
        <pre class="mem">${esc(pcState?.coach_memory_md || '尚未同步記憶')}</pre>
      </details>
    </div>
  `;
}

function renderSettingsTab() {
  const swOk = 'serviceWorker' in navigator && window.isSecureContext;
  return `
    <div class="card">
      <div class="card-title"><span>⚡ 1 秒快速綁定（最推薦）</span></div>
      <div class="alert alert-info" style="margin-bottom:8px;font-size:0.78rem;">
        在宿舍電腦打開中樞 → 點右上「<strong>☁️ 雲端接力同步</strong>」→ 按「<strong>📋 複製手機 1 秒設定碼</strong>」，傳到手機貼在下方即可一次搞定！
      </div>
      <textarea id="bundleInp" rows="3" placeholder='貼上 {"v":1,"gistId":"...","githubToken":"...","geminiKey":"..."}'></textarea>
      <button class="btn btn-primary" style="width:100%;margin-top:8px;" onclick="applyQuickBundle()">🚀 一鍵匯入並立即同步</button>
    </div>

    <div class="card">
      <div class="card-title"><span>🔧 手動設定（只存於這支手機，絕不上傳公開程式）</span></div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div><label class="field">GitHub Gist ID</label><input id="gistInp" value="${esc(cfg.gistId)}" placeholder="例：a1b2c3d4e5..." /></div>
        <div><label class="field">GitHub Sync Token (gist 權限)</label><input id="ghTokInp" type="password" value="${esc(cfg.githubToken)}" placeholder="ghp_..." /></div>
        <div><label class="field">Gemini API Key（供 AI 估餐與問教練）</label><input id="gemKeyInp" type="password" value="${esc(cfg.geminiKey)}" placeholder="AIza... / AQ..." /></div>
        <button class="btn btn-ok" onclick="saveManualSettings()">💾 儲存設定並立即同步</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>🩺 系統與安裝狀態</span></div>
      <div style="font-size:0.8rem;line-height:1.65;">
        • 手機 App 版本：<strong>${APP_BUILD_TAG}</strong><br/>
        • 安全網址與離線真 App 支援：<strong>${swOk ? '✅ 支援（可點 Chrome 選單「安裝應用程式」）' : '⚠️ 非 HTTPS（部署到 GitHub Pages 後即解鎖）'}</strong><br/>
        • 電腦資料最後匯出：<strong>${esc(lastSyncAt || '尚未同步')}</strong><br/>
        • 手機待電腦接收佇列：<strong>${phoneQueue.length} 筆</strong>
      </div>
      <button class="btn btn-sub" style="width:100%;margin-top:8px;" onclick="syncCloud(false)">🔄 立即重新同步雲端</button>
    </div>
  `;
}

function render() {
  updateHeaderUI();
  const root = document.getElementById('app');
  if (activeTab === 'nutrition') root.innerHTML = renderNutritionTab();
  else if (activeTab === 'chat') {
    root.innerHTML = renderChatTab();
    const feed = document.getElementById('chatFeed');
    if (feed) feed.scrollTop = feed.scrollHeight;
  } else if (activeTab === 'plan') root.innerHTML = renderPlanTab();
  else root.innerHTML = renderSettingsTab();
}

// Initial boot + auto-sync whenever app comes back to foreground
render();
if (cfg.gistId && cfg.githubToken) {
  syncCloud(true);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cfg.gistId && cfg.githubToken) {
    syncCloud(true);
  }
});
