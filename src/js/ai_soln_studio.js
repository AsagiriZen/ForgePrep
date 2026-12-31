    // ==================== AI SOLUTION STUDIO (v3.3.56) ====================
    // Multi-Key Pool, Passkey-Encrypted Vault (PBKDF2 + AES-256-GCM),
    // Two-Tier Chem Renderer (SmilesDrawer + lazy RDKit.js), Sandboxed Physics SVG,
    // Exact Safe Math Plotter, and Parallel Bulk AI Solutions Queue.
    (function initAiSolnStudio() {
      const META_KEYS_ID = 'gemini_api_keys';
      const META_WORKERS_ID = 'gemini_ai_workers';
      const DEFAULT_WORKERS = 6;
      const MAX_WORKERS = 12;
      const VAULT_ITERATIONS = 150000;

      // ---------- Utility helpers ----------
      function b64FromBytes(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      }
      function bytesFromB64(b64) {
        const bin = atob(String(b64 || ''));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      function b64FromJson(obj) {
        const json = JSON.stringify(obj);
        const bytes = new TextEncoder().encode(json);
        return b64FromBytes(bytes);
      }
      function jsonFromB64(b64) {
        const bytes = bytesFromB64(b64);
        return JSON.parse(new TextDecoder().decode(bytes));
      }
      function keyFingerprint(k) {
        const s = String(k || '').trim();
        let h = 2166136261;
        for (let i = 0; i < s.length; i++) {
          h ^= s.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return 'k_' + ((h >>> 0).toString(16).padStart(8, '0'));
      }
      function maskApiKey(k) {
        const s = String(k || '').trim();
        if (s.length <= 10) return '••••••';
        return `${s.slice(0, 6)}…${s.slice(-4)}`;
      }
      function parseApiKeysBulk(rawText) {
        const tokens = String(rawText || '')
          .split(/[\r\n,;|\s]+/)
          .map((t) => t.replace(/^["'`]+|["'`]+$/g, '').trim())
          .filter((t) => t.length >= 16 && /^[A-Za-z0-9_\-:.]+$/.test(t));
        return Array.from(new Set(tokens));
      }
      function isDarkUi() {
        const th = document.documentElement?.getAttribute('data-theme') || localStorage.getItem('examforge_theme') || 'light';
        return th === 'dark';
      }

      // ---------- 1. Multi-Key Pool Manager ----------
      if (!state._keyModelCooldownUntil) state._keyModelCooldownUntil = {};
      if (!Array.isArray(state.savedGeminiApiKeys)) state.savedGeminiApiKeys = [];
      let _rrCursor = 0;

      async function loadKeyPoolFromDb() {
        try {
          const rec = await idbGet('meta', META_KEYS_ID);
          const list = Array.isArray(rec?.value) ? rec.value.filter((k) => typeof k === 'string' && k.trim().length >= 16) : [];
          if (list.length > 0) {
            state.savedGeminiApiKeys = Array.from(new Set(list.map((k) => k.trim())));
          } else if (state.savedGeminiApiKey && state.savedGeminiApiKey.trim().length >= 16) {
            state.savedGeminiApiKeys = [state.savedGeminiApiKey.trim()];
          }
          const wRec = await idbGet('meta', META_WORKERS_ID);
          const w = Number(wRec?.value);
          state.aiParallelWorkers = (Number.isFinite(w) && w >= 1 && w <= MAX_WORKERS) ? Math.round(w) : DEFAULT_WORKERS;
        } catch {
          state.aiParallelWorkers = state.aiParallelWorkers || DEFAULT_WORKERS;
        }
        if (state.savedGeminiApiKeys.length > 0 && !state.savedGeminiApiKey) {
          state.savedGeminiApiKey = state.savedGeminiApiKeys[0];
        }
        return state.savedGeminiApiKeys;
      }

      async function saveKeyPoolToDb(keys, { workers = null, persistLocal = true } = {}) {
        const uniq = Array.from(new Set((keys || []).map((k) => String(k || '').trim()).filter((k) => k.length >= 16)));
        state.savedGeminiApiKeys = uniq;
        if (uniq.length > 0) {
          state.savedGeminiApiKey = uniq[0];
          const inp = document.getElementById('ai-api-key');
          if (inp && !inp.value.trim()) inp.value = uniq[0];
          if (persistLocal) {
            try { localStorage.setItem('examforge_gemini_key', uniq[0]); } catch {}
            await idbPut('meta', { key: 'gemini_api_key', value: uniq[0] });
            await idbPut('meta', { key: META_KEYS_ID, value: uniq });
          }
        } else {
          state.savedGeminiApiKey = '';
          if (persistLocal) {
            try { localStorage.removeItem('examforge_gemini_key'); } catch {}
            await idbPut('meta', { key: 'gemini_api_key', value: '' });
            await idbPut('meta', { key: META_KEYS_ID, value: [] });
          }
        }
        if (workers !== null && Number.isFinite(Number(workers))) {
          const clamped = Math.max(1, Math.min(MAX_WORKERS, Math.round(Number(workers))));
          state.aiParallelWorkers = clamped;
          if (persistLocal) await idbPut('meta', { key: META_WORKERS_ID, value: clamped });
        }
        updateKeyPoolBadges();
        if (typeof window.syncSettingsApiKeyUI === 'function') {
          try { window.syncSettingsApiKeyUI(); } catch {}
        }
        return uniq;
      }

      function getAllKeys() {
        const set = new Set();
        const typed = document.getElementById('ai-api-key')?.value?.trim() || '';
        if (typed.length >= 16) set.add(typed);
        if (state.savedGeminiApiKey && state.savedGeminiApiKey.trim().length >= 16) set.add(state.savedGeminiApiKey.trim());
        for (const k of (state.savedGeminiApiKeys || [])) {
          if (typeof k === 'string' && k.trim().length >= 16) set.add(k.trim());
        }
        return Array.from(set);
      }

      function getKeyCooldownRemainingMs(key, model) {
        const fp = keyFingerprint(key);
        const now = Date.now();
        const km = state._keyModelCooldownUntil[`${fp}::${model || '*'}`] || 0;
        const ka = state._keyModelCooldownUntil[`${fp}::*`] || 0;
        return Math.max(0, Math.max(km, ka) - now);
      }

      function markKeyCooldown(key, model, ms, isDaily = false) {
        const fp = keyFingerprint(key);
        const dur = Math.max(5000, Math.min(isDaily ? 3600000 : 120000, ms || 25000));
        state._keyModelCooldownUntil[`${fp}::${model || '*'}`] = Date.now() + dur;
        if (isDaily) state._keyModelCooldownUntil[`${fp}::*`] = Date.now() + Math.min(dur, 1800000);
      }

      function acquireHealthyKey(model, excludeSet = null) {
        const keys = getAllKeys();
        if (keys.length === 0) return null;
        const excl = excludeSet instanceof Set ? excludeSet : new Set();
        for (let i = 0; i < keys.length; i++) {
          const idx = (_rrCursor + i) % keys.length;
          const k = keys[idx];
          if (excl.has(k)) continue;
          if (getKeyCooldownRemainingMs(k, model) === 0) {
            _rrCursor = (idx + 1) % keys.length;
            return k;
          }
        }
        // Fallback: shortest cooldown not currently in-flight
        const avail = keys.filter((k) => !excl.has(k));
        if (avail.length > 0) {
          avail.sort((a, b) => getKeyCooldownRemainingMs(a, model) - getKeyCooldownRemainingMs(b, model));
          return avail[0];
        }
        return null;
      }

      function getParallelWorkersCount() {
        const w = Number(state.aiParallelWorkers);
        return (Number.isFinite(w) && w >= 1 && w <= MAX_WORKERS) ? Math.round(w) : DEFAULT_WORKERS;
      }

      function updateKeyPoolBadges() {
        const count = getAllKeys().length;
        const workers = getParallelWorkersCount();
        document.querySelectorAll('[data-key-pool-count]').forEach((el) => {
          el.textContent = count > 0 ? `${count} key${count === 1 ? '' : 's'}` : '0 keys';
        });
        document.querySelectorAll('[data-key-pool-workers]').forEach((el) => {
          el.textContent = `${Math.min(workers, Math.max(1, count))}×`;
        });
        const badge = document.getElementById('ai-key-saved-badge');
        if (badge && count > 0) {
          badge.classList.remove('hidden');
          badge.textContent = count > 1 ? `${count} Keys Saved ✓` : 'Saved ✓';
        }
      }

      // ---------- 2. Passkey-Encrypted Vault (PBKDF2 + AES-256-GCM) ----------
      function isValidEncryptedVault(obj) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
        if (obj.alg !== 'AES-256-GCM' || obj.kdf !== 'PBKDF2-SHA256') return false;
        if (typeof obj.salt !== 'string' || typeof obj.iv !== 'string' || typeof obj.ciphertext !== 'string') return false;
        if (!obj.salt || !obj.iv || !obj.ciphertext) return false;
        // Never allow stray plaintext key fields inside vault
        for (const k of Object.keys(obj)) {
          if (/gemini|api.?key|secret|plaintext/i.test(k)) return false;
        }
        return true;
      }

      async function deriveAesKey(passkey, saltBytes, iterations) {
        if (!globalThis.crypto?.subtle) throw new Error('Web Crypto API is unavailable in this browser context.');
        const baseKey = await globalThis.crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(String(passkey || '')),
          { name: 'PBKDF2' },
          false,
          ['deriveKey']
        );
        return globalThis.crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
          baseKey,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      }

      async function encryptApiKeysWithPasskey(keys, passkey) {
        const cleanKeys = Array.from(new Set((keys || []).map((k) => String(k || '').trim()).filter((k) => k.length >= 16)));
        if (cleanKeys.length === 0) throw new Error('No API keys available to encrypt.');
        const pw = String(passkey || '');
        if (pw.length < 4) throw new Error('Passkey must be at least 4 characters.');
        const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const aesKey = await deriveAesKey(pw, salt, VAULT_ITERATIONS);
        const plaintext = new TextEncoder().encode(JSON.stringify({ keys: cleanKeys, v: 1 }));
        const ctBuf = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintext);
        return {
          version: 1,
          alg: 'AES-256-GCM',
          kdf: 'PBKDF2-SHA256',
          iter: VAULT_ITERATIONS,
          salt: b64FromBytes(salt),
          iv: b64FromBytes(iv),
          ciphertext: b64FromBytes(new Uint8Array(ctBuf))
        };
      }

      async function decryptApiKeysWithPasskey(vault, passkey) {
        if (!isValidEncryptedVault(vault)) throw new Error('Invalid encrypted API key vault.');
        const pw = String(passkey || '');
        if (!pw) throw new Error('Passkey is required.');
        const salt = bytesFromB64(vault.salt);
        const iv = bytesFromB64(vault.iv);
        const ct = bytesFromB64(vault.ciphertext);
        const iter = Math.max(10000, Math.min(1000000, Number(vault.iter) || VAULT_ITERATIONS));
        const aesKey = await deriveAesKey(pw, salt, iter);
        let ptBuf;
        try {
          ptBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
        } catch {
          throw new Error('Incorrect passkey or corrupted vault.');
        }
        const decoded = JSON.parse(new TextDecoder().decode(new Uint8Array(ptBuf)));
        const list = Array.isArray(decoded?.keys) ? decoded.keys : [];
        return list.filter((k) => typeof k === 'string' && k.trim().length >= 16).map((k) => k.trim());
      }

      async function promptPasskeyModal({ mode = 'decrypt', title = '', subtitle = '', confirmLabel = '' } = {}) {
        return new Promise((resolve) => {
          document.getElementById('ef-passkey-modal')?.remove();
          const wrap = document.createElement('div');
          wrap.id = 'ef-passkey-modal';
          wrap.className = 'fixed inset-0 z-[105] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4';
          const isEnc = mode === 'encrypt';
          wrap.innerHTML = `
            <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-full overflow-hidden">
              <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                <h3 class="text-sm font-bold text-slate-900">${escapeHtml(title || (isEnc ? 'Protect API Keys With Passkey' : 'Unlock Encrypted API Keys'))}</h3>
                <button type="button" data-pk-close class="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">&times;</button>
              </div>
              <div class="p-5 space-y-3 text-xs">
                <p class="text-[11px] text-slate-600 leading-relaxed">${escapeHtml(subtitle || (isEnc ? 'Keys are encrypted locally with AES-256-GCM (PBKDF2-SHA256) before being added. Plaintext keys never leave your device.' : 'An encrypted API key vault was found. Enter its passkey to unlock your keys locally, or Skip to restore everything else.'))}</p>
                <input id="ef-pk-input" type="password" autocomplete="new-password" placeholder="Enter passkey (min 4 chars)..." class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-violet-500" />
                ${isEnc ? '<input id="ef-pk-confirm" type="password" autocomplete="new-password" placeholder="Confirm passkey..." class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-violet-500" />' : ''}
                <p id="ef-pk-err" class="hidden text-[11px] font-semibold text-rose-600"></p>
              </div>
              <div class="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2">
                <button type="button" data-pk-close class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-100">${isEnc ? 'Cancel' : 'Skip Keys'}</button>
                <button type="button" id="ef-pk-ok" class="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold">${escapeHtml(confirmLabel || (isEnc ? 'Encrypt & Include' : 'Unlock Keys'))}</button>
              </div>
            </div>`;
          document.body.appendChild(wrap);
          const inp = document.getElementById('ef-pk-input');
          const conf = document.getElementById('ef-pk-confirm');
          const errEl = document.getElementById('ef-pk-err');
          const finish = (val) => { wrap.remove(); resolve(val); };
          wrap.querySelectorAll('[data-pk-close]').forEach((b) => b.addEventListener('click', () => finish(null)));
          wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(null); });
          const submit = () => {
            const pw = inp.value || '';
            if (pw.length < 4) {
              errEl.textContent = 'Passkey must be at least 4 characters.';
              errEl.classList.remove('hidden');
              return;
            }
            if (isEnc && pw !== (conf?.value || '')) {
              errEl.textContent = 'Passkeys do not match.';
              errEl.classList.remove('hidden');
              return;
            }
            finish(pw);
          };
          document.getElementById('ef-pk-ok').addEventListener('click', submit);
          [inp, conf].filter(Boolean).forEach((el) => el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); submit(); }
            if (e.key === 'Escape') { e.preventDefault(); finish(null); }
          }));
          setTimeout(() => inp?.focus(), 40);
        });
      }

      async function tryUnlockVaultAndSave(vault) {
        if (!isValidEncryptedVault(vault)) return 0;
        for (let tries = 0; tries < 3; tries++) {
          const pw = await promptPasskeyModal({
            mode: 'decrypt',
            title: tries === 0 ? 'Unlock Encrypted API Key Vault' : 'Wrong Passkey — Try Again',
            subtitle: tries === 0
              ? 'Enter the passkey protecting the API key pool in this backup/sync. Click "Skip Keys" to continue without importing keys.'
              : 'That passkey could not decrypt the vault. Try again or click "Skip Keys".'
          });
          if (!pw) return 0;
          try {
            const keys = await decryptApiKeysWithPasskey(vault, pw);
            if (keys.length > 0) {
              const merged = Array.from(new Set([...getAllKeys(), ...keys]));
              await saveKeyPoolToDb(merged, { persistLocal: true });
              showToast(`Unlocked & added ${keys.length} encrypted API key${keys.length === 1 ? '' : 's'}!`, 'success');
              return keys.length;
            }
            return 0;
          } catch (err) {
            showToast(err?.message || 'Decryption failed.', 'error');
          }
        }
        return 0;
      }

      // ---------- 3. API Key Pool Management Modal ----------
      async function openAiKeyPoolModal() {
        await loadKeyPoolFromDb();
        document.getElementById('ef-key-pool-modal')?.remove();
        const wrap = document.createElement('div');
        wrap.id = 'ef-key-pool-modal';
        wrap.className = 'fixed inset-0 z-[95] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4';
        wrap.innerHTML = `
          <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
              <div>
                <h3 class="text-sm sm:text-base font-bold text-slate-900">Gemini API Key Pool &amp; Parallel Workers</h3>
                <p class="text-[11px] text-slate-500">Rotate across multiple separate-project keys automatically for faster bulk solutions</p>
              </div>
              <button type="button" data-kp-close class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">&times;</button>
            </div>
            <div class="p-5 overflow-y-auto space-y-4 text-xs scrollbar-thin">
              <div class="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-[11px] text-slate-700 leading-relaxed">
                <strong>Tip:</strong> Keys from <strong>different Google Cloud projects</strong> each get their own quota pool. Gemini TTS audio and normal text/vision models also track separate per-model limits.
              </div>
              <div class="space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <label class="font-bold text-slate-800">Parallel Workers (Bulk AI Solutions)</label>
                  <span id="kp-workers-val" class="font-mono font-bold text-violet-700 bg-violet-50 border border-violet-200 px-2 py-0.5 rounded-md">${getParallelWorkersCount()} workers</span>
                </div>
                <input id="kp-workers-slider" type="range" min="1" max="${MAX_WORKERS}" step="1" value="${getParallelWorkersCount()}" class="w-full accent-violet-600" />
                <p class="text-[10.5px] text-slate-500">Recommended sweet spot on 8 GB RAM laptops: <strong>6 workers</strong> (rotates across all healthy keys; max 1 active request per key).</p>
              </div>
              <div class="space-y-1.5">
                <label class="font-bold text-slate-800 block">Add Keys (Paste 1 or many — newline, comma, or space separated)</label>
                <textarea id="kp-bulk-input" rows="3" autocomplete="off" spellcheck="false" placeholder="AIzaSy... (paste up to 18+ keys at once)" class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-violet-500"></textarea>
                <div class="flex items-center justify-between gap-2">
                  <button type="button" id="kp-add-btn" class="px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs">Add to Pool</button>
                  <button type="button" id="kp-clear-btn" class="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 font-semibold text-[11px]">Clear All Keys</button>
                </div>
              </div>
              <div class="space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-slate-800">Active Pool (<span id="kp-count-lbl">0</span>)</span>
                  <span class="text-[10.5px] text-slate-400">Stored locally in IndexedDB only</span>
                </div>
                <div id="kp-list" class="space-y-1.5 max-h-48 overflow-y-auto pr-0.5 scrollbar-thin"></div>
              </div>
            </div>
            <div class="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-2 shrink-0">
              <span class="text-[10.5px] text-slate-500">🔒 Plaintext keys are always stripped from exports &amp; sync.</span>
              <button type="button" data-kp-close class="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">Done</button>
            </div>
          </div>`;
        document.body.appendChild(wrap);

        const renderList = () => {
          const keys = getAllKeys();
          const listEl = document.getElementById('kp-list');
          const countEl = document.getElementById('kp-count-lbl');
          if (countEl) countEl.textContent = String(keys.length);
          if (!listEl) return;
          if (keys.length === 0) {
            listEl.innerHTML = '<div class="rounded-lg border border-dashed border-slate-300 p-4 text-center text-[11px] text-slate-400">No keys saved yet. Paste one or more Gemini API keys above.</div>';
            return;
          }
          const activeModel = state.savedGeminiModel || document.getElementById('ai-model')?.value || 'gemini-2.5-flash-lite';
          listEl.innerHTML = keys.map((k, idx) => {
            const rem = Math.ceil(getKeyCooldownRemainingMs(k, activeModel) / 1000);
            const badge = rem > 0
              ? `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">Cooldown ${rem}s</span>`
              : `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">Ready</span>`;
            return `
              <div class="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-1.5">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="text-[10px] font-mono text-slate-400">#${idx + 1}</span>
                  <span class="font-mono text-[11px] font-semibold text-slate-800 truncate">${escapeHtml(maskApiKey(k))}</span>
                  ${badge}
                </div>
                <button type="button" data-kp-del="${idx}" class="text-[11px] font-semibold text-rose-500 hover:text-rose-700 px-1.5 py-0.5 rounded hover:bg-rose-50">Remove</button>
              </div>`;
          }).join('');
          listEl.querySelectorAll('[data-kp-del]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const i = Number(btn.dataset.kpDel);
              const next = getAllKeys().filter((_, idx) => idx !== i);
              await saveKeyPoolToDb(next, { persistLocal: true });
              const mainInp = document.getElementById('ai-api-key');
              if (mainInp) mainInp.value = next[0] || '';
              renderList();
            });
          });
        };

        const slider = document.getElementById('kp-workers-slider');
        const valLbl = document.getElementById('kp-workers-val');
        slider?.addEventListener('input', async () => {
          const w = Number(slider.value) || DEFAULT_WORKERS;
          if (valLbl) valLbl.textContent = `${w} worker${w === 1 ? '' : 's'}`;
          await saveKeyPoolToDb(getAllKeys(), { workers: w, persistLocal: true });
        });
        document.getElementById('kp-add-btn')?.addEventListener('click', async () => {
          const ta = document.getElementById('kp-bulk-input');
          const found = parseApiKeysBulk(ta?.value || '');
          if (found.length === 0) {
            showToast('No valid API keys detected (paste keys starting with AIza...).', 'error');
            return;
          }
          const prev = getAllKeys();
          const merged = Array.from(new Set([...prev, ...found]));
          const added = merged.length - prev.length;
          await saveKeyPoolToDb(merged, { persistLocal: true });
          const mainInp = document.getElementById('ai-api-key');
          if (mainInp && !mainInp.value.trim()) mainInp.value = merged[0] || '';
          if (ta) ta.value = '';
          renderList();
          showToast(added > 0 ? `Added ${added} new key${added === 1 ? '' : 's'} (${merged.length} total in pool)!` : 'All pasted keys were already in the pool.');
        });
        document.getElementById('kp-clear-btn')?.addEventListener('click', () => {
          openModal('Clear All API Keys?', 'Remove every saved Gemini API key from this browser?', 'Clear All', async () => {
            await saveKeyPoolToDb([], { persistLocal: true });
            const mainInp = document.getElementById('ai-api-key');
            if (mainInp) mainInp.value = '';
            renderList();
            showToast('Cleared all saved API keys.', 'info');
          }, true);
        });
        wrap.querySelectorAll('[data-kp-close]').forEach((b) => b.addEventListener('click', () => wrap.remove()));
        wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
        renderList();
      }

      // ---------- 4. Visual Diagram Renderers ----------
      // 4A. Strict Physics SVG Sanitizer (rendered inside <img> data URI for full JS isolation)
      function sanitizeAiSvg(raw, { adaptDark = false } = {}) {
        const s = String(raw || '').trim();
        const match = s.match(/<svg[\s\S]*?<\/svg>/i);
        if (!match) return '';
        let svg = match[0];
        // Strip dangerous tags completely
        svg = svg
          .replace(/<\s*script[\s\S]*?<\s*\/\s*script\s*>/gi, '')
          .replace(/<\s*foreignObject[\s\S]*?<\s*\/\s*foreignObject\s*>/gi, '')
          .replace(/<\s*(?:iframe|object|embed|link|meta|audio|video|image)[^>]*>(?:[\s\S]*?<\s*\/\s*(?:iframe|object|embed|audio|video|image)\s*>)?/gi, '')
          .replace(/<\s*style[\s\S]*?<\s*\/\s*style\s*>/gi, '');
        // Strip inline event handlers & dangerous hrefs/urls
        svg = svg
          .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
          .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|javascript:|data:)[^"]*"|'\s*(?:https?:|javascript:|data:)[^']*')/gi, '')
          .replace(/url\(\s*['"]?\s*(?:https?:|javascript:|data:)[^)]*\)/gi, 'none');
        // Inspect opening <svg ...> tag
        const openTagMatch = svg.match(/^<svg\b[^>]*>/i);
        if (openTagMatch) {
          let openTag = openTagMatch[0];
          if (!/\bxmlns\s*=/i.test(openTag)) {
            openTag = openTag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
          }
          // Derive explicit width/height from viewBox so <img> data URIs never collapse
          const vbMatch = openTag.match(/\bviewBox\s*=\s*["']\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*["']/i);
          if (vbMatch) {
            const vbW = Math.max(40, Math.min(1200, Math.round(parseFloat(vbMatch[3]) || 360)));
            const vbH = Math.max(40, Math.min(900, Math.round(parseFloat(vbMatch[4]) || 180)));
            if (!/\bwidth\s*=/i.test(openTag)) openTag = openTag.replace(/^<svg\b/i, `<svg width="${vbW}"`);
            if (!/\bheight\s*=/i.test(openTag)) openTag = openTag.replace(/^<svg\b/i, `<svg height="${vbH}"`);
          }
          if (!/\bfont-family\s*=/i.test(openTag)) {
            openTag = openTag.replace(/^<svg\b/i, '<svg font-family="system-ui, -apple-system, sans-serif"');
          }
          if (adaptDark && !/\bfill\s*=/i.test(openTag)) {
            openTag = openTag.replace(/^<svg\b/i, '<svg fill="#e2e8f0"');
          }
          svg = openTag + svg.slice(openTagMatch[0].length);
        }
        // Adapt dark-ink strokes/fills nicely when rendered in Dark Mode
        if (adaptDark) {
          svg = svg
            .replace(/\b(stroke|fill)\s*=\s*(["'])\s*(?:#000000|#000|#0f172a|#111827|#1e293b|#334155|black)\s*\2/gi, '$1=$2#e2e8f0$2')
            .replace(/\b(fill)\s*=\s*(["'])\s*(?:#ffffff|#fff|white)\s*\2/gi, '$1=$2transparent$2')
            .replace(/(stroke|fill)\s*:\s*(?:#000000|#000|#0f172a|#111827|#1e293b|#334155|black)\b/gi, '$1:#e2e8f0')
            .replace(/(fill)\s*:\s*(?:#ffffff|#fff|white)\b/gi, '$1:transparent');
        }
        return svg;
      }

      function parseVisualJsonSpec(rawBody) {
        let cleaned = String(rawBody || '')
          .trim()
          .replace(/^```(?:json|chem-reaction|math-plot)?\s*/i, '')
          .replace(/```$/, '')
          .replace(/[\u201C\u201D]/g, '"')
          .replace(/[\u2018\u2019]/g, "'")
          .replace(/,\s*([}\]])/g, '$1')
          .trim();
        try {
          const obj = JSON.parse(cleaned);
          if (obj && typeof obj === 'object') return obj;
        } catch {}
        return parseJsonObjectResilient(cleaned);
      }

      function formatChemFormulaBadge(text, dark) {
        const s = escapeHtml(String(text || '').trim())
          .replace(/([A-Za-z)\]])(\d+)/g, '$1<sub>$2</sub>')
          .replace(/\^([+\-0-9]+)/g, '<sup>$1</sup>');
        return `<div class="px-3 py-2 rounded-lg border ${dark ? 'border-slate-600 bg-slate-800/80 text-slate-100' : 'border-slate-200 bg-slate-50 text-slate-800'} text-sm font-semibold font-serif text-center whitespace-nowrap">${s}</div>`;
      }

      // 4B. Safe Mathematical Expression Parser (NO eval / NO new Function!)
      function tokenizeMath(expr) {
        let s = String(expr || '')
          .replace(/×/g, '*')
          .replace(/÷/g, '/')
          .replace(/−/g, '-')
          .replace(/π/g, 'pi')
          .replace(/\s+/g, '');
        const tokens = [];
        let i = 0;
        while (i < s.length) {
          const ch = s[i];
          if (/[0-9.]/.test(ch)) {
            let num = '';
            while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
            const val = parseFloat(num);
            if (!Number.isFinite(val)) return null;
            tokens.push({ t: 'num', v: val });
          } else if (/[a-zA-Z]/.test(ch)) {
            let id = '';
            while (i < s.length && /[a-zA-Z0-9]/.test(s[i])) id += s[i++];
            const low = id.toLowerCase();
            if (low === 'pi') tokens.push({ t: 'num', v: Math.PI });
            else if (low === 'e') tokens.push({ t: 'num', v: Math.E });
            else if (low === 'x') tokens.push({ t: 'var', v: 'x' });
            else tokens.push({ t: 'fn', v: low });
          } else if ('+-*/^(),'.includes(ch)) {
            tokens.push({ t: 'op', v: ch });
            i++;
          } else {
            return null;
          }
        }
        // Insert implicit multiplication (e.g., 2x -> 2*x, x(x+1) -> x*(x+1), )x -> )*x)
        const out = [];
        for (let j = 0; j < tokens.length; j++) {
          const cur = tokens[j];
          if (j > 0) {
            const prev = tokens[j - 1];
            const prevIsVal = prev.t === 'num' || prev.t === 'var' || (prev.t === 'op' && prev.v === ')');
            const curStartsVal = cur.t === 'var' || cur.t === 'fn' || cur.t === 'num' || (cur.t === 'op' && cur.v === '(');
            if (prevIsVal && curStartsVal && !(prev.t === 'fn')) out.push({ t: 'op', v: '*' });
          }
          out.push(cur);
        }
        return out;
      }

      const MATH_FNS = {
        sin: Math.sin,
        cos: Math.cos,
        tan: Math.tan,
        cot: (v) => 1 / Math.tan(v),
        sec: (v) => 1 / Math.cos(v),
        csc: (v) => 1 / Math.sin(v),
        asin: Math.asin,
        acos: Math.acos,
        atan: Math.atan,
        sinh: Math.sinh,
        cosh: Math.cosh,
        tanh: Math.tanh,
        ln: Math.log,
        log: Math.log,
        log10: Math.log10,
        exp: Math.exp,
        sqrt: Math.sqrt,
        abs: Math.abs,
        floor: Math.floor,
        ceil: Math.ceil
      };

      function compileSafeMathExpr(expr) {
        const tokens = tokenizeMath(expr);
        if (!tokens || tokens.length === 0) return null;
        return function evalAt(xVal) {
          let pos = 0;
          const peek = () => tokens[pos];
          const consume = () => tokens[pos++];
          const parseExpr = () => {
            let left = parseTerm();
            while (peek()?.t === 'op' && (peek().v === '+' || peek().v === '-')) {
              const op = consume().v;
              const right = parseTerm();
              left = op === '+' ? left + right : left - right;
            }
            return left;
          };
          const parseTerm = () => {
            let left = parsePower();
            while (peek()?.t === 'op' && (peek().v === '*' || peek().v === '/')) {
              const op = consume().v;
              const right = parsePower();
              left = op === '*' ? left * right : left / right;
            }
            return left;
          };
          const parsePower = () => {
            let base = parseUnary();
            if (peek()?.t === 'op' && peek().v === '^') {
              consume();
              const exp = parsePower();
              return Math.pow(base, exp);
            }
            return base;
          };
          const parseUnary = () => {
            if (peek()?.t === 'op' && (peek().v === '+' || peek().v === '-')) {
              const op = consume().v;
              const val = parseUnary();
              return op === '-' ? -val : val;
            }
            return parsePrimary();
          };
          const parsePrimary = () => {
            const tok = peek();
            if (!tok) return NaN;
            if (tok.t === 'num') { consume(); return tok.v; }
            if (tok.t === 'var') { consume(); return xVal; }
            if (tok.t === 'fn') {
              consume();
              const fn = MATH_FNS[tok.v];
              if (!fn) return NaN;
              if (peek()?.t === 'op' && peek().v === '(') {
                consume();
                const arg = parseExpr();
                if (peek()?.t === 'op' && peek().v === ')') consume();
                return fn(arg);
              }
              return fn(parseUnary());
            }
            if (tok.t === 'op' && tok.v === '(') {
              consume();
              const val = parseExpr();
              if (peek()?.t === 'op' && peek().v === ')') consume();
              return val;
            }
            return NaN;
          };
          try {
            const res = parseExpr();
            return Number.isFinite(res) ? res : NaN;
          } catch {
            return NaN;
          }
        };
      }

      function renderMathPlotSvg(spec) {
        if (!spec || typeof spec !== 'object') return '';
        const xMin = Number.isFinite(Number(spec.xRange?.[0])) ? Number(spec.xRange[0]) : -5;
        const xMax = Number.isFinite(Number(spec.xRange?.[1])) ? Number(spec.xRange[1]) : 5;
        const yMin = Number.isFinite(Number(spec.yRange?.[0])) ? Number(spec.yRange[0]) : -5;
        const yMax = Number.isFinite(Number(spec.yRange?.[1])) ? Number(spec.yRange[1]) : 5;
        if (!(xMax > xMin) || !(yMax > yMin)) return '';

        const W = 460; const H = 250; const PAD = 30;
        const plotW = W - PAD * 2; const plotH = H - PAD * 2;
        const sx = (x) => PAD + ((x - xMin) / (xMax - xMin)) * plotW;
        const sy = (y) => PAD + plotH - ((y - yMin) / (yMax - yMin)) * plotH;
        const dark = isDarkUi();
        const bg = dark ? '#0f172a' : '#ffffff';
        const gridCol = dark ? '#1e293b' : '#e2e8f0';
        const axisCol = dark ? '#94a3b8' : '#334155';
        const txtCol = dark ? '#cbd5e1' : '#475569';
        const palette = dark ? ['#818cf8', '#2dd4bf', '#fbbf24', '#fb7185'] : ['#4f46e5', '#0d9488', '#d97706', '#e11d48'];

        const niceStep = (span) => {
          const raw = span / 6;
          const mag = Math.pow(10, Math.floor(Math.log10(raw)));
          const n = raw / mag;
          if (n <= 1.5) return mag;
          if (n <= 3.5) return 2 * mag;
          if (n <= 7.5) return 5 * mag;
          return 10 * mag;
        };
        const xStep = niceStep(xMax - xMin);
        const yStep = niceStep(yMax - yMin);
        const fmtTick = (v) => (Math.abs(v) < 1e-9 ? '0' : (Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v * 100) / 100) : v.toFixed(1)));

        let gridSvg = '';
        for (let x = Math.ceil(xMin / xStep) * xStep; x <= xMax + 1e-9; x += xStep) {
          const px = sx(x).toFixed(1);
          gridSvg += `<line x1="${px}" y1="${PAD}" x2="${px}" y2="${H - PAD}" stroke="${gridCol}" stroke-width="1"/>`;
          gridSvg += `<text x="${px}" y="${H - PAD + 13}" font-size="9" text-anchor="middle" fill="${txtCol}">${fmtTick(x)}</text>`;
        }
        for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax + 1e-9; y += yStep) {
          const py = sy(y).toFixed(1);
          gridSvg += `<line x1="${PAD}" y1="${py}" x2="${W - PAD}" y2="${py}" stroke="${gridCol}" stroke-width="1"/>`;
          gridSvg += `<text x="${PAD - 5}" y="${Number(py) + 3}" font-size="9" text-anchor="end" fill="${txtCol}">${fmtTick(y)}</text>`;
        }
        const xAxisY = (yMin <= 0 && yMax >= 0) ? sy(0) : H - PAD;
        const yAxisX = (xMin <= 0 && xMax >= 0) ? sx(0) : PAD;
        const axesSvg = `
          <line x1="${PAD}" y1="${xAxisY.toFixed(1)}" x2="${W - PAD}" y2="${xAxisY.toFixed(1)}" stroke="${axisCol}" stroke-width="1.3"/>
          <line x1="${yAxisX.toFixed(1)}" y1="${PAD}" x2="${yAxisX.toFixed(1)}" y2="${H - PAD}" stroke="${axisCol}" stroke-width="1.3"/>`;

        const fnSpecs = Array.isArray(spec.fns) ? spec.fns.slice(0, 4) : [];
        const compiled = fnSpecs.map((f) => compileSafeMathExpr(typeof f === 'string' ? f : (f?.expr || '')));
        let shadeSvg = '';
        if (spec.shade && compiled.length > 0) {
          const i1 = Number(spec.shade.fn1 ?? 0);
          const i2 = Number(spec.shade.fn2 ?? -1);
          const from = Number.isFinite(Number(spec.shade.from)) ? Math.max(xMin, Number(spec.shade.from)) : xMin;
          const to = Number.isFinite(Number(spec.shade.to)) ? Math.min(xMax, Number(spec.shade.to)) : xMax;
          const f1 = compiled[i1];
          const f2 = i2 >= 0 ? compiled[i2] : () => 0;
          if (f1 && f2 && to > from) {
            const topPts = []; const botPts = [];
            const N = 80;
            for (let k = 0; k <= N; k++) {
              const x = from + (k / N) * (to - from);
              const y1 = f1(x); const y2 = f2(x);
              if (Number.isFinite(y1) && Number.isFinite(y2)) {
                const cy1 = Math.max(yMin, Math.min(yMax, y1));
                const cy2 = Math.max(yMin, Math.min(yMax, y2));
                topPts.push(`${sx(x).toFixed(1)},${sy(cy1).toFixed(1)}`);
                botPts.unshift(`${sx(x).toFixed(1)},${sy(cy2).toFixed(1)}`);
              }
            }
            if (topPts.length > 2) {
              shadeSvg = `<polygon points="${topPts.concat(botPts).join(' ')}" fill="${palette[0]}" fill-opacity="0.16" stroke="none"/>`;
            }
          }
        }

        const clipId = `mp_clip_${Math.random().toString(36).slice(2, 8)}`;
        let curvesSvg = '';
        let legendSvg = '';
        const spanY = yMax - yMin;
        compiled.forEach((fn, idx) => {
          if (!fn) return;
          const color = (typeof fnSpecs[idx] === 'object' && fnSpecs[idx]?.color) ? String(fnSpecs[idx].color) : palette[idx % palette.length];
          const label = (typeof fnSpecs[idx] === 'object' && fnSpecs[idx]?.label) ? String(fnSpecs[idx].label) : String(typeof fnSpecs[idx] === 'string' ? fnSpecs[idx] : fnSpecs[idx]?.expr || `f${idx + 1}`);
          const SAMPLES = 240;
          let d = ''; let penDown = false; let prevY = NaN;
          for (let k = 0; k <= SAMPLES; k++) {
            const x = xMin + (k / SAMPLES) * (xMax - xMin);
            const y = fn(x);
            if (!Number.isFinite(y) || Math.abs(y) > spanY * 12) { penDown = false; prevY = NaN; continue; }
            if (penDown && Number.isFinite(prevY) && Math.abs(y - prevY) > spanY * 1.4) penDown = false;
            const px = sx(x).toFixed(1); const py = sy(y).toFixed(1);
            d += penDown ? ` L${px} ${py}` : ` M${px} ${py}`;
            penDown = true; prevY = y;
          }
          if (d) curvesSvg += `<path d="${d}" fill="none" stroke="${escapeHtml(color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
          const ly = PAD - 12;
          const lx = PAD + idx * 105;
          legendSvg += `<line x1="${lx}" y1="${ly}" x2="${lx + 14}" y2="${ly}" stroke="${escapeHtml(color)}" stroke-width="2.2"/><text x="${lx + 18}" y="${ly + 3}" font-size="9" font-weight="600" fill="${txtCol}">${escapeHtml(label.slice(0, 18))}</text>`;
        });

        let ptsSvg = '';
        for (const pt of (Array.isArray(spec.points) ? spec.points.slice(0, 10) : [])) {
          const pxVal = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.x);
          const pyVal = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.y);
          const lbl = Array.isArray(pt) ? String(pt[2] || '') : String(pt?.label || '');
          if (!Number.isFinite(pxVal) || !Number.isFinite(pyVal)) continue;
          const cx = sx(pxVal).toFixed(1); const cy = sy(pyVal).toFixed(1);
          ptsSvg += `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${palette[3]}" stroke="${bg}" stroke-width="1.4"/>`;
          if (lbl) ptsSvg += `<text x="${Number(cx) + 6}" y="${Number(cy) - 5}" font-size="9" font-weight="700" fill="${axisCol}">${escapeHtml(lbl.slice(0, 22))}</text>`;
        }

        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" style="width:100%;max-width:460px;height:auto;background:${bg};border-radius:8px;">
          <defs><clipPath id="${clipId}"><rect x="${PAD}" y="${PAD}" width="${plotW}" height="${plotH}"/></clipPath></defs>
          ${gridSvg}${axesSvg}${legendSvg}
          <g clip-path="url(#${clipId})">${shadeSvg}${curvesSvg}${ptsSvg}</g>
        </svg>`;
      }

      // 4C. Two-Tier Organic Chemistry Renderer (SmilesDrawer default + lazy RDKit.js WASM)
      let _smilesDrawerProm = null;
      let _rdkitProm = null;
      let _rdkitInstance = null;

      function needsRdkit(smiles) {
        const s = String(smiles || '');
        if (/[@\/\\]/.test(s)) return true; // stereochemistry (wedge/dash, E/Z)
        if (/[+\-]/.test(s)) return true;    // formal charges (like H-C≡O+)
        if (/%\d{2}|[0-9]{2}/.test(s)) return true; // polycyclic / bridged rings
        return false;
      }

      function loadScriptOnce(url) {
        return new Promise((resolve, reject) => {
          const existing = document.querySelector(`script[src="${url}"]`);
          if (existing) {
            if (existing.dataset.loaded === '1') return resolve();
            existing.addEventListener('load', resolve, { once: true });
            existing.addEventListener('error', () => reject(new Error(`Failed to load ${url}`)), { once: true });
            return;
          }
          const sc = document.createElement('script');
          sc.src = url;
          sc.async = true;
          sc.crossOrigin = 'anonymous';
          sc.onload = () => { sc.dataset.loaded = '1'; resolve(); };
          sc.onerror = () => reject(new Error(`Failed to load ${url}`));
          document.head.appendChild(sc);
        });
      }

      async function ensureSmilesDrawer() {
        if (window.SmilesDrawer) return window.SmilesDrawer;
        if (!_smilesDrawerProm) {
          _smilesDrawerProm = loadScriptOnce('https://unpkg.com/smiles-drawer@2.1.7/dist/smiles-drawer.min.js')
            .then(() => window.SmilesDrawer)
            .catch((err) => { _smilesDrawerProm = null; throw err; });
        }
        return _smilesDrawerProm;
      }

      async function ensureRdkit() {
        if (_rdkitInstance) return _rdkitInstance;
        if (!_rdkitProm) {
          _rdkitProm = loadScriptOnce('https://unpkg.com/@rdkit/rdkit@2024.9.5/dist/RDKit_minimal.js')
            .then(() => {
              if (typeof window.initRDKitModule !== 'function') throw new Error('RDKit loader unavailable');
              return window.initRDKitModule({
                locateFile: (file) => `https://unpkg.com/@rdkit/rdkit@2024.9.5/dist/${file}`
              });
            })
            .then((mod) => { _rdkitInstance = mod; return mod; })
            .catch((err) => { _rdkitProm = null; throw err; });
        }
        return _rdkitProm;
      }

      async function renderSmilesWithSmilesDrawer(smiles, dark) {
        const SD = await ensureSmilesDrawer();
        return new Promise((resolve, reject) => {
          try {
            const W = 196; const H = 142;
            const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            svgEl.setAttribute('width', String(W));
            svgEl.setAttribute('height', String(H));
            svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
            const drawer = new SD.SvgDrawer({
              width: W,
              height: H,
              bondThickness: 1.5,
              fontSizeLarge: 11,
              fontSizeSmall: 8,
              padding: 14,
              compactDrawing: false,
              terminalCarbons: false,
              explicitHydrogens: false
            });
            SD.parse(smiles, (tree) => {
              try {
                drawer.draw(tree, svgEl, dark ? 'dark' : 'light', false);
                if (!svgEl.getAttribute('viewBox')) svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
                svgEl.style.background = 'transparent';
                svgEl.style.maxWidth = '100%';
                svgEl.style.height = 'auto';
                svgEl.style.display = 'block';
                resolve({ html: svgEl.outerHTML, engine: 'SmilesDrawer' });
              } catch (e) { reject(e); }
            }, (err) => reject(err || new Error('Invalid SMILES')));
          } catch (e) { reject(e); }
        });
      }

      async function renderSmilesWithRdkit(smiles, dark) {
        const rdkit = await ensureRdkit();
        const mol = rdkit.get_mol(smiles);
        if (!mol || !mol.is_valid()) {
          try { mol?.delete?.(); } catch {}
          throw new Error('RDKit could not parse SMILES');
        }
        try {
          let svg = mol.get_svg(210, 148);
          if (!/\bviewBox\s*=/i.test(svg.slice(0, 260))) {
            svg = svg.replace(/^<svg\b/i, '<svg viewBox="0 0 210 148"');
          }
          svg = svg.replace(/^<svg\b/i, '<svg style="max-width:100%;height:auto;display:block;"');
          if (dark) {
            svg = svg
              .replace(/fill:#(?:FFFFFF|fff)/gi, 'fill:transparent')
              .replace(/stroke:#(?:000000|000)\b/gi, 'stroke:#e2e8f0')
              .replace(/fill:#(?:000000|000)\b/gi, 'fill:#e2e8f0');
          } else {
            svg = svg.replace(/fill:#(?:FFFFFF|fff)/gi, 'fill:transparent');
          }
          return { html: svg, engine: 'RDKit' };
        } finally {
          try { mol.delete(); } catch {}
        }
      }

      async function renderSmilesToSvg(smiles, { forceHq = false, label = '' } = {}) {
        const s = String(smiles || '').trim();
        const dark = isDarkUi();
        if (!s) {
          if (label) return { html: formatChemFormulaBadge(label, dark), engine: 'formula' };
          return { html: '', engine: 'none' };
        }
        // Detect non-SMILES placeholder strings like "R-COOH", "Ph-CH2-Br", "Ar-NH2", or generic words
        const looksLikePlaceholder = /\b(?:R|Ar|Ph|X|Alk|Nu|E\+?)\b|-/.test(s) && !/\[|\]|=|#|\(|\)|c1|C1/.test(s);
        if (looksLikePlaceholder || /\s/.test(s)) {
          return { html: formatChemFormulaBadge(label || s, dark), engine: 'formula' };
        }
        const tryRdkitFirst = forceHq || needsRdkit(s);
        if (tryRdkitFirst) {
          try { return await renderSmilesWithRdkit(s, dark); }
          catch { /* fall through to SmilesDrawer */ }
        }
        try {
          return await renderSmilesWithSmilesDrawer(s, dark);
        } catch {
          if (!tryRdkitFirst) {
            try { return await renderSmilesWithRdkit(s, dark); } catch {}
          }
          return {
            html: formatChemFormulaBadge(label || s, dark),
            engine: 'fallback'
          };
        }
      }

      async function renderChemReactionBlock(container, spec, forceHq = false) {
        const steps = Array.isArray(spec?.steps) ? spec.steps.slice(0, 6) : [];
        const arrows = Array.isArray(spec?.arrows) ? spec.arrows : [];
        if (steps.length === 0) {
          container.innerHTML = '';
          return;
        }
        const dark = isDarkUi();
        const renderedSteps = await Promise.all(steps.map((st) => renderSmilesToSvg(st.smiles || '', { forceHq, label: st.label || st.formula || '' })));
        const usedEngines = Array.from(new Set(renderedSteps.map((r) => r.engine).filter((e) => e !== 'fallback' && e !== 'none' && e !== 'formula')));
        const engineLabel = usedEngines.length > 0 ? usedEngines.join(' + ') : 'Structure';

        const partsHtml = steps.map((st, idx) => {
          const isFallbackBadge = renderedSteps[idx].engine === 'formula' || renderedSteps[idx].engine === 'fallback';
          const showLabel = st.label && !isFallbackBadge;
          const card = `
            <div class="flex flex-col items-center justify-center min-w-[110px] max-w-[210px] px-1 shrink-0">
              <div class="flex items-center justify-center w-full">${renderedSteps[idx].html}</div>
              ${showLabel ? `<span class="mt-1 text-[11px] font-semibold ${dark ? 'text-slate-200' : 'text-slate-700'} text-center leading-snug">${escapeHtml(st.label)}</span>` : ''}
              ${st.role ? `<span class="mt-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full ${dark ? 'bg-amber-500/15 text-amber-300' : 'bg-indigo-50 text-indigo-700'} text-center leading-tight">${escapeHtml(st.role)}</span>` : ''}
            </div>`;
          if (idx >= steps.length - 1) return card;
          const ar = arrows[idx] || {};
          const isPlus = ar.type === 'plus' || st.plusAfter === true;
          if (isPlus) {
            return `${card}<div class="px-1 text-lg font-bold ${dark ? 'text-slate-300' : 'text-slate-600'} self-center shrink-0">+</div>`;
          }
          return `${card}
            <div class="flex flex-col items-center justify-center px-1.5 min-w-[84px] max-w-[165px] self-center shrink-0">
              <span class="text-[11px] font-semibold text-center leading-tight ${dark ? 'text-sky-300' : 'text-slate-800'} mb-1">${escapeHtml(ar.top || '')}</span>
              <svg width="82" height="14" viewBox="0 0 82 14" xmlns="http://www.w3.org/2000/svg" class="shrink-0">
                <line x1="2" y1="7" x2="73" y2="7" stroke="${dark ? '#94a3b8' : '#334155'}" stroke-width="1.8"/>
                <path d="M68 2.5 L79 7 L68 11.5" fill="none" stroke="${dark ? '#94a3b8' : '#334155'}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
              </svg>
              <span class="text-[10.5px] text-center leading-tight ${dark ? 'text-slate-400' : 'text-slate-600'} mt-1">${escapeHtml(ar.bottom || '')}</span>
            </div>`;
        }).join('');

        container.innerHTML = `
          <div class="ef-ai-diagram-wrap my-3 rounded-xl border ${dark ? 'border-slate-700 bg-slate-900/75' : 'border-indigo-200/80 bg-white'} p-3.5 overflow-x-auto shadow-2xs">
            <div class="flex items-center justify-between gap-2 mb-2.5">
              <span class="text-[10.5px] font-bold uppercase tracking-wider ${dark ? 'text-indigo-300' : 'text-indigo-700'}">${escapeHtml(spec.title || 'Reaction Mechanism')}</span>
              <div class="flex items-center gap-1.5">
                <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded ${dark ? 'bg-slate-800 text-slate-400' : 'bg-slate-100 text-slate-500'}">${escapeHtml(engineLabel)}</span>
                <button type="button" data-chem-hq-btn class="text-[9.5px] font-bold px-1.5 py-0.5 rounded border ${forceHq ? 'bg-violet-600 text-white border-violet-600' : (dark ? 'bg-slate-800 text-violet-300 border-slate-600 hover:bg-slate-700' : 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100')}" title="Render with RDKit.js WASM (accurate stereochemistry &amp; charges)">HQ</button>
              </div>
            </div>
            <div class="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-3 py-1">${partsHtml}</div>
          </div>`;
        container.querySelector('[data-chem-hq-btn]')?.addEventListener('click', () => {
          renderChemReactionBlock(container, spec, !forceHq);
        });
      }

      // Hook for formatSolutionHtml(): replaces fenced visual blocks AND backticked/bare <svg> BEFORE HTML-escaping
      function extractVisualBlocks(rawText) {
        const blocks = [];
        const addBlock = (kind, body) => {
          const idx = blocks.length;
          blocks.push({ kind, body: String(body || '').trim() });
          return `\n\n@@EF_VIS_${idx}@@\n\n`;
        };
        let src = String(rawText || '');
        // 1. Standard fenced blocks: chem-reaction, diagram-svg, math-plot, svg, xml, html (with optional newline after tag)
        src = src.replace(/```(chem-reaction|diagram-svg|math-plot|svg|xml|html)\s*([\s\S]*?)```/gi, (full, kindRaw, body) => {
          const k = kindRaw.toLowerCase();
          const b = String(body || '').trim();
          if (k === 'svg' || k === 'xml' || k === 'html') {
            return /<svg[\s>]/i.test(b) ? addBlock('diagram-svg', b) : full;
          }
          return addBlock(k, b);
        });
        // 2. Fenced ```json blocks that contain chem-reaction or math-plot schemas
        src = src.replace(/```json\s*([\s\S]*?)```/gi, (full, body) => {
          const b = String(body || '').trim();
          if (/"steps"\s*:\s*\[/.test(b) && /"smiles"\s*:/.test(b)) return addBlock('chem-reaction', b);
          if (/"fns"\s*:\s*\[/.test(b) && /"xRange"\s*:/.test(b)) return addBlock('math-plot', b);
          return full;
        });
        // 3. Inline backticked or triple-backticked <svg ...>...</svg> (fixes SS-1!)
        src = src.replace(/`{1,3}\s*(<svg[\s\S]*?<\/svg>)\s*`{1,3}/gi, (_, svgBody) => addBlock('diagram-svg', svgBody));
        // 4. Bare raw <svg ...>...</svg> anywhere in the solution
        src = src.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svgBody) => addBlock('diagram-svg', svgBody));
        return { text: src, blocks };
      }

      function renderVisualPlaceholderHtml(block) {
        const payloadB64 = b64FromJson(block);
        return `<div class="ef-ai-visual my-3" data-vis-kind="${escapeHtml(block.kind)}" data-vis-b64="${escapeHtml(payloadB64)}"><div class="text-[11px] text-slate-400 italic py-2 text-center">Rendering ${escapeHtml(block.kind)}…</div></div>`;
      }

      async function hydrateAiDiagrams(rootEl = document) {
        const nodes = Array.from((rootEl || document).querySelectorAll('.ef-ai-visual[data-vis-b64]'));
        const dark = isDarkUi();
        for (const el of nodes) {
          if (el.dataset.visDone === '1') continue;
          el.dataset.visDone = '1';
          let block;
          try { block = jsonFromB64(el.dataset.visB64); } catch { continue; }
          try {
            if (block.kind === 'chem-reaction') {
              const spec = parseVisualJsonSpec(block.body);
              await renderChemReactionBlock(el, spec, false);
            } else if (block.kind === 'diagram-svg') {
              const cleanSvg = sanitizeAiSvg(block.body, { adaptDark: dark });
              if (!cleanSvg) { el.innerHTML = ''; continue; }
              const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg)}`;
              el.innerHTML = `
                <div class="ef-ai-diagram-wrap my-3 rounded-xl border ${dark ? 'border-slate-700 bg-slate-900/75' : 'border-slate-200 bg-white'} p-3.5 flex flex-col items-center shadow-2xs">
                  <span class="self-start text-[10px] font-bold uppercase tracking-wider ${dark ? 'text-sky-300' : 'text-sky-700'} mb-2">Diagram</span>
                  <img src="${dataUri}" alt="Physics Diagram" class="ef-ai-diagram-img w-full max-w-[440px] max-h-72 h-auto rounded-lg object-contain" />
                </div>`;
            } else if (block.kind === 'math-plot') {
              const spec = parseVisualJsonSpec(block.body);
              const svg = renderMathPlotSvg(spec);
              if (!svg) { el.innerHTML = ''; continue; }
              el.innerHTML = `
                <div class="ef-ai-diagram-wrap my-3 rounded-xl border ${dark ? 'border-slate-700 bg-slate-900/75' : 'border-slate-200 bg-white'} p-3.5 flex flex-col items-center shadow-2xs">
                  <span class="self-start text-[10px] font-bold uppercase tracking-wider ${dark ? 'text-emerald-300' : 'text-emerald-700'} mb-2">${escapeHtml(spec?.title || 'Function Graph')}</span>
                  ${svg}
                </div>`;
            }
          } catch {
            el.innerHTML = `<div class="text-[11px] font-mono text-slate-400 italic py-1.5 text-center">Could not render diagram.</div>`;
          }
        }
      }

      // ---------- 5. Enhanced AI Prompt & Structured Parser ----------
      function buildDetailedSolutionPrompt(q, { mode = 'detailed', userAnswer = '', explainExistingSol = false } = {}) {
        const hasKnownKey = Boolean(String(q.correctAnswer || '').trim()) || q.type === 'Subjective';
        const subjHint = String(q.subject || '').toLowerCase();

        if (mode === 'hint') {
          return `You are a JEE tutor. Give a crisp, non-spoiling HINT (2-3 short lines max) with the core concept or starting equation — DO NOT reveal the final answer or solve the whole problem.\nSubject: ${q.subject || 'General'} | Type: ${q.type}${q.paragraphText ? `\nPassage: ${q.paragraphText}` : ''}${q.text ? `\nQ: ${q.text}` : ''}`;
        }

        const visualGuide = /chem/i.test(subjHint)
          ? `For Organic Chemistry reactions/mechanisms, include a fenced \`\`\`chem-reaction JSON block on its own blank-line-separated paragraph inside "solution":\n\`\`\`chem-reaction\n{"title":"Reaction Steps","steps":[{"smiles":"c1ccccc1","label":"Benzene"},{"smiles":"O=Cc1ccccc1","label":"Benzaldehyde","role":"Product"}],"arrows":[{"top":"CO + HCl","bottom":"AlCl3"}]}\n\`\`\`\nUse ONLY valid canonical SMILES (never use placeholders like R, Ar, Ph, X — use concrete structures like c1ccccc1 or CC). Put reagents/conditions on arrow "top"/"bottom".`
          : (/phys/i.test(subjHint)
            ? `If a free-body diagram, circuit, optics ray diagram, or vector sketch helps, include a clean fenced \`\`\`diagram-svg block on its own blank-line-separated paragraph inside "solution" (NEVER wrap <svg> in single backticks!). Use viewBox="0 0 380 180", generous padding so labels never clip or overlap lines/circles, crisp dark strokes #0f172a, clear text labels with font-size="13", and NO scripts/external links.`
            : (/math/i.test(subjHint)
              ? `If a graph helps (functions, conics, area between curves, roots), include a \`\`\`math-plot fenced JSON block on its own blank-line-separated paragraph inside "solution":\n\`\`\`math-plot\n{"title":"Graph","xRange":[-4,4],"yRange":[-2,6],"fns":[{"expr":"x^2","label":"y=x^2"}],"points":[{"x":0,"y":0,"label":"(0,0)"}]}\n\`\`\`\nOnly use standard math ops (+,-,*,/,^,sin,cos,tan,log,ln,exp,sqrt,abs,pi,e).`
              : `Include a visual block (\`\`\`chem-reaction, \`\`\`diagram-svg, or \`\`\`math-plot) on its own blank-line-separated paragraph only if genuinely helpful. NEVER wrap <svg> in single backticks.`));

        const mistakeLine = userAnswer
          ? `\nStudent submitted WRONG answer: "${userAnswer}". Briefly point out the likely mistake in 1 short sentence as the first paragraph of "solution".`
          : '';
        const explainLine = explainExistingSol && q.solutionImageDataUrl
          ? `\nAn official solution image is attached — unpack skipped steps clearly so a student understands WHY each step works.`
          : '';

        return `You are an expert JEE Main & JEE Advanced tutor writing a textbook-quality worked solution.
Return ONLY valid JSON with these exact keys:
- "solution": Clean, well-spaced, step-by-step derivation (NEVER write a single wall of text!). Formatting rules:
  * Separate every step and paragraph with a blank line (\\n\\n).
  * Use short, crisp sentences (1-2 lines per paragraph).
  * Label major stages like **Step 1 — Setup:**, **Step 2 — Apply Law:**, **Step 3 — Solve:**.
  * Put EVERY important equation or algebraic derivation line on its own display math block using $$...$$ surrounded by blank lines (ALWAYS close $$ with $$, never $| or single $). Use inline $...$ only for small symbols inside prose.
  * IMPORTANT JSON ESCAPING: ALWAYS double-escape LaTeX backslashes inside JSON strings (e.g. "\\\\frac", "\\\\text", "\\\\theta", "\\\\times", "\\\\xrightarrow", "\\\\rightarrow", "\\\\beta"). Never emit typos like H_2\\O.
  * End with a clear final line: **Hence, the correct option is (X).** (or final numerical value).
  * ${visualGuide}
- "shortcut": A dedicated fast exam-hall shortcut/trick (dimensional analysis, option elimination, limiting case, symmetry, or rapid memory rule). Use clean spacing and $$...$$ if showing a formula. If no reliable shortcut truly exists, explicitly write: "No reliable shortcut — stick to the standard method."
- "takeaway": One crisp 1-line revision rule/formula to remember (use clean $...$ LaTeX).
- "correctAnswer": ${hasKnownKey ? `Verify against official key "${q.correctAnswer || ''}". Return the key you independently derive.` : 'Exact final answer key (e.g. A, B,D, or numerical value).'}
- "keyMismatchNote": Empty string "" if your derivation matches the official key; otherwise explain briefly why they differ.
${mistakeLine}${explainLine}
Subject: ${q.subject || 'General'} | Chapter: ${q.topic || ''} | Type: ${q.type}${q.paragraphText ? `\nPassage: ${q.paragraphText}` : ''}${q.text ? `\nQ: ${q.text}` : ''}`;
      }

      function computeThinkingConfig(q, mode = 'detailed') {
        if (mode === 'hint') return { thinkingBudget: 0 };
        const isHard = /hard|adv/i.test(`${q.difficulty || ''} ${q.source || ''} ${q.exercise || ''}`) ||
          /multiple|numerical|matrix|paragraph/i.test(String(q.type || ''));
        return { thinkingBudget: isHard ? 1024 : 512 };
      }

      async function generateRichAiSolution(q, { apiKey = '', model = '', mode = 'detailed', userAnswer = '', explainExistingSol = false, signal = null, interactiveFast = true } = {}) {
        const chosenModel = model || state.savedGeminiModel || document.getElementById('ai-model')?.value || 'gemini-2.5-flash-lite';
        const usedKey = apiKey || acquireHealthyKey(chosenModel);
        if (!usedKey) throw new Error('No Gemini API key configured.');

        const parts = [{ text: buildDetailedSolutionPrompt(q, { mode, userAnswer, explainExistingSol }) }];
        const attachImg = async (url, maxDim = 960, qual = 0.78) => {
          if (typeof url === 'string' && url.includes(',')) {
            const c = await compressDataUrlForAi(url, maxDim, qual);
            if (c?.data) parts.push({ inline_data: { mime_type: c.mimeType, data: c.data } });
          }
        };
        await attachImg(q.paragraphImageDataUrl, 960, 0.76);
        await attachImg(q.imageDataUrl, 960, 0.78);
        if (Array.isArray(q.extraImages)) {
          for (const ex of q.extraImages.slice(0, 3)) {
            const u = typeof ex === 'string' ? ex : ex?.dataUrl;
            await attachImg(u, 900, 0.74);
          }
        }
        if (explainExistingSol) await attachImg(q.solutionImageDataUrl, 1024, 0.76);

        const isHint = mode === 'hint';
        const genConfig = {
          temperature: 0.15,
          maxOutputTokens: isHint ? 260 : 2400,
          thinkingConfig: computeThinkingConfig(q, mode)
        };
        if (!isHint) {
          genConfig.responseMimeType = 'application/json';
          genConfig.responseSchema = {
            type: 'OBJECT',
            properties: {
              solution: { type: 'STRING' },
              shortcut: { type: 'STRING' },
              takeaway: { type: 'STRING' },
              correctAnswer: { type: 'STRING' },
              keyMismatchNote: { type: 'STRING' }
            },
            required: ['solution', 'shortcut']
          };
        }

        try {
          const data = await callGeminiWithRetryAndFallback(
            usedKey,
            chosenModel,
            { contents: [{ parts }], generationConfig: genConfig },
            null,
            { interactiveFast, signal, skipGlobalGap: !interactiveFast }
          );
          const rawTxt = extractGeminiResponseText(data);
          if (isHint) return { hint: rawTxt.trim(), keyUsed: usedKey };
          const parsed = parseJsonObjectResilient(rawTxt);
          const solution = String(parsed?.solution || '').trim() || rawTxt.trim();
          if (!solution) throw new Error('Empty response from Gemini.');
          return {
            solution,
            shortcut: String(parsed?.shortcut || '').trim() || 'No reliable shortcut — stick to the standard method.',
            takeaway: String(parsed?.takeaway || '').trim(),
            correctAnswer: String(parsed?.correctAnswer || '').trim().toUpperCase(),
            keyMismatchNote: String(parsed?.keyMismatchNote || '').trim(),
            keyUsed: usedKey
          };
        } catch (err) {
          if (/429|rate|quota|exhausted|resource_exhausted/i.test(String(err?.message || ''))) {
            const isDaily = /per\s*day|daily|rpd/i.test(String(err?.message || ''));
            markKeyCooldown(usedKey, chosenModel, isDaily ? 900000 : 35000, isDaily);
          }
          throw err;
        }
      }

      // ---------- 6. Bulk AI Solutions Queue (Chapter / Subject / Book / Test) ----------
      let _bulkState = {
        running: false,
        stopAfterCurrent: false,
        abortCtrl: null,
        minimized: false,
        hasFinishedResult: false,
        scopeLabel: '',
        items: [],
        failedItems: [],
        errorCounts: {},
        lastErrorMsg: '',
        done: 0,
        ok: 0,
        fail: 0,
        startedAt: 0,
        workers: DEFAULT_WORKERS
      };
      const _keyLastCallTs = {};
      let _bulkUiLastPaintTs = 0;
      let _bulkUiTimer = null;

      function isQuestionMissingSol(q) {
        return !String(q.solution || '').trim()
          && !q._hasSolutionText
          && !q.solutionImageDataUrl
          && !q._hasSolImg
          && !String(q.aiSolution || '').trim()
          && !q._hasAiSolution;
      }

      function formatEta(sec) {
        if (!Number.isFinite(sec) || sec <= 0) return '—';
        if (sec < 60) return `${Math.ceil(sec)}s`;
        const m = Math.floor(sec / 60);
        const s = Math.round(sec % 60);
        return `${m}m ${s}s`;
      }

      function categorizeBulkError(errMsg) {
        const s = String(errMsg || 'Unknown error');
        if (/no\s+longer\s+available|deprecated|not\s+found|retired/i.test(s)) return 'Model unavailable for key (auto-skipped)';
        if (/429|rate|quota|exhausted|resource_exhausted/i.test(s)) {
          return /per\s*day|daily|rpd/i.test(s) ? 'Daily quota exhausted (RPD)' : 'Rate limit (HTTP 429 RPM)';
        }
        if (/503|overloaded|high\s+demand|busy|unavailable/i.test(s)) return 'Model overloaded (503)';
        if (/timeout|timed?\s*out|aborted/i.test(s)) return 'Request timeout';
        if (/network|failed to fetch|offline/i.test(s)) return 'Network error';
        if (/401|403|api.?key|invalid/i.test(s)) return 'API key invalid/blocked';
        return s.slice(0, 72);
      }

      function getTopBulkErrorSummary() {
        const entries = Object.entries(_bulkState.errorCounts || {}).sort((a, b) => b[1] - a[1]);
        if (entries.length === 0) return '';
        const [label, cnt] = entries[0];
        return `${label} (${cnt}×)`;
      }

      function getSoonestKeyWaitMs(model, excludeSet = null) {
        const keys = getAllKeys();
        if (keys.length === 0) return 0;
        const excl = excludeSet instanceof Set ? excludeSet : new Set();
        let best = Infinity;
        for (const k of keys) {
          if (excl.has(k)) continue;
          const rem = getKeyCooldownRemainingMs(k, model);
          if (rem < best) best = rem;
        }
        return Number.isFinite(best) ? best : 0;
      }

      function abortableBulkSleep(ms, signal) {
        const waitMs = Math.max(0, Number(ms) || 0);
        if (waitMs === 0) return Promise.resolve();
        if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(tid);
            reject(new DOMException('Aborted', 'AbortError'));
          };
          const tid = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, waitMs);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }

      function renderBulkPill() {
        let pill = document.getElementById('ef-ai-bulk-pill');
        const shouldShow = (_bulkState.running || _bulkState.hasFinishedResult) && _bulkState.minimized;
        if (!shouldShow) {
          pill?.remove();
          return;
        }
        if (!pill) {
          pill = document.createElement('button');
          pill.id = 'ef-ai-bulk-pill';
          pill.type = 'button';
          pill.className = 'fixed bottom-4 right-4 z-[96] px-3.5 py-2 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-lg flex items-center gap-2 transition';
          pill.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            showLiveBulkModal();
          });
          document.body.appendChild(pill);
        }
        const total = _bulkState.items.length || 1;
        if (_bulkState.running) {
          pill.className = 'fixed bottom-4 right-4 z-[96] px-3.5 py-2 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-lg flex items-center gap-2 transition';
          pill.textContent = `✨ AI Solns ${_bulkState.done}/${total}`;
        } else if (_bulkState.fail > 0) {
          pill.className = 'fixed bottom-4 right-4 z-[96] px-3.5 py-2 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-lg flex items-center gap-2 transition';
          pill.textContent = `⚠ AI Solns ${_bulkState.ok}/${total} (${_bulkState.fail} failed)`;
        } else {
          pill.className = 'fixed bottom-4 right-4 z-[96] px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-lg flex items-center gap-2 transition';
          pill.textContent = `✓ AI Solns ${_bulkState.ok}/${total}`;
        }
      }

      function paintBulkUiNow() {
        _bulkUiLastPaintTs = Date.now();
        const total = _bulkState.items.length || 1;
        const pct = Math.min(100, Math.round((_bulkState.done / total) * 100));
        const elapsedSec = _bulkState.startedAt ? (Date.now() - _bulkState.startedAt) / 1000 : 0;
        const etaSec = _bulkState.done > 0 ? (elapsedSec / _bulkState.done) * (total - _bulkState.done) : 0;
        const bar = document.getElementById('ef-bq-bar');
        const pctEl = document.getElementById('ef-bq-pct');
        const stEl = document.getElementById('ef-bq-status');
        const etaEl = document.getElementById('ef-bq-eta');
        const errEl = document.getElementById('ef-bq-err-summary');
        const scopeEl = document.getElementById('ef-bq-scope-lbl');
        if (scopeEl) scopeEl.textContent = _bulkState.scopeLabel || 'Bulk AI Solutions';
        if (bar) bar.style.width = `${pct}%`;
        if (pctEl) pctEl.textContent = `${pct}%`;
        if (stEl) stEl.textContent = `${_bulkState.ok} done · ${_bulkState.fail} failed · ${_bulkState.done}/${_bulkState.items.length}`;
        if (etaEl) etaEl.textContent = _bulkState.running ? `ETA ${formatEta(etaSec)}` : 'Finished';
        if (errEl) {
          const summary = getTopBulkErrorSummary();
          if (summary && _bulkState.fail > 0) {
            errEl.textContent = `Top error: ${summary}`;
            errEl.classList.remove('hidden');
          } else if (_bulkState.lastErrorMsg && _bulkState.running) {
            errEl.textContent = _bulkState.lastErrorMsg;
            errEl.classList.remove('hidden');
          } else {
            errEl.classList.add('hidden');
          }
        }
        const stopBtn = document.getElementById('ef-bq-stop-btn');
        const abortBtn = document.getElementById('ef-bq-abort-btn');
        const closeDoneBtn = document.getElementById('ef-bq-close-done-btn');
        const retryBtn = document.getElementById('ef-bq-retry-btn');
        if (_bulkState.running) {
          stopBtn?.classList.remove('hidden');
          abortBtn?.classList.remove('hidden');
          closeDoneBtn?.classList.add('hidden');
          retryBtn?.classList.add('hidden');
        } else {
          stopBtn?.classList.add('hidden');
          abortBtn?.classList.add('hidden');
          closeDoneBtn?.classList.remove('hidden');
          if (_bulkState.failedItems.length > 0 && retryBtn) {
            retryBtn.textContent = `Retry Failed (${_bulkState.failedItems.length})`;
            retryBtn.classList.remove('hidden');
          } else {
            retryBtn?.classList.add('hidden');
          }
        }
        renderBulkPill();
      }

      function updateBulkUi(force = false) {
        if (force || (Date.now() - _bulkUiLastPaintTs >= 250)) {
          if (_bulkUiTimer) { clearTimeout(_bulkUiTimer); _bulkUiTimer = null; }
          paintBulkUiNow();
        } else if (!_bulkUiTimer) {
          _bulkUiTimer = setTimeout(() => {
            _bulkUiTimer = null;
            paintBulkUiNow();
          }, 260);
        }
      }

      function ensureBulkModalElement({ scopeLabel = '', setupHtml = '' } = {}) {
        let wrap = document.getElementById('ef-ai-bulk-modal');
        if (wrap) return wrap;
        wrap = document.createElement('div');
        wrap.id = 'ef-ai-bulk-modal';
        wrap.className = 'fixed inset-0 z-[98] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4';
        wrap.innerHTML = `
          <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <h3 class="text-sm font-bold text-slate-900 truncate">✨ Generate Bulk AI Solutions</h3>
                <p id="ef-bq-scope-lbl" class="text-[11px] text-slate-500 truncate">${escapeHtml(scopeLabel || _bulkState.scopeLabel || 'Selection')}</p>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button type="button" id="ef-bq-min-btn" class="px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-500 hover:bg-slate-100">Minimize</button>
                <button type="button" id="ef-bq-x-btn" class="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">&times;</button>
              </div>
            </div>
            <div id="ef-bq-setup" class="p-5 space-y-3.5 text-xs">${setupHtml}</div>
            <div id="ef-bq-run" class="hidden p-5 space-y-3 text-xs">
              <div class="flex items-center justify-between">
                <span id="ef-bq-status" class="font-semibold text-slate-800">Starting…</span>
                <span id="ef-bq-pct" class="font-mono font-bold text-violet-700">0%</span>
              </div>
              <div class="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                <div id="ef-bq-bar" class="h-full bg-gradient-to-r from-violet-600 to-indigo-500 transition-all duration-150" style="width:0%"></div>
              </div>
              <p id="ef-bq-err-summary" class="hidden rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 font-medium"></p>
              <div class="flex items-center justify-between text-[11px] text-slate-500">
                <span>Saves to IndexedDB after each question</span>
                <span id="ef-bq-eta" class="font-mono font-semibold text-slate-700">ETA —</span>
              </div>
              <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" id="ef-bq-stop-btn" class="px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-semibold text-[11px] hover:bg-amber-100">Stop After Current</button>
                <button type="button" id="ef-bq-abort-btn" class="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-semibold text-[11px] hover:bg-rose-100">Abort Now</button>
                <button type="button" id="ef-bq-retry-btn" class="hidden px-3 py-1.5 rounded-lg bg-violet-600 text-white font-bold text-[11px] hover:bg-violet-700">Retry Failed</button>
                <button type="button" id="ef-bq-close-done-btn" class="hidden px-4 py-1.5 rounded-lg bg-slate-900 text-white font-bold text-[11px] hover:bg-slate-800">Done</button>
              </div>
            </div>
          </div>`;
        document.body.appendChild(wrap);
        document.getElementById('ef-bq-min-btn')?.addEventListener('click', () => {
          _bulkState.minimized = true;
          wrap.classList.add('hidden');
          renderBulkPill();
        });
        const closeSafe = () => {
          if (_bulkState.running) {
            _bulkState.minimized = true;
            wrap.classList.add('hidden');
            renderBulkPill();
          } else {
            _bulkState.minimized = false;
            _bulkState.hasFinishedResult = false;
            renderBulkPill();
            wrap.remove();
          }
        };
        document.getElementById('ef-bq-x-btn')?.addEventListener('click', closeSafe);
        document.getElementById('ef-bq-close-done-btn')?.addEventListener('click', () => {
          _bulkState.minimized = false;
          _bulkState.hasFinishedResult = false;
          renderBulkPill();
          wrap.remove();
        });
        document.getElementById('ef-bq-stop-btn')?.addEventListener('click', () => {
          _bulkState.stopAfterCurrent = true;
          showToast('Stopping after in-flight requests finish…', 'info');
        });
        document.getElementById('ef-bq-abort-btn')?.addEventListener('click', () => {
          _bulkState.stopAfterCurrent = true;
          try { _bulkState.abortCtrl?.abort('User aborted bulk AI queue'); } catch {}
          showToast('Aborted bulk AI queue. Finished solutions are safely saved.', 'info');
        });
        document.getElementById('ef-bq-retry-btn')?.addEventListener('click', () => {
          const retryQs = _bulkState.failedItems.map((x) => x.q);
          if (retryQs.length > 0) runBulkQueue(retryQs, { workers: _bulkState.workers || DEFAULT_WORKERS });
        });
        return wrap;
      }

      function showLiveBulkModal() {
        _bulkState.minimized = false;
        const wrap = ensureBulkModalElement({ scopeLabel: _bulkState.scopeLabel });
        wrap.classList.remove('hidden');
        document.getElementById('ef-bq-setup')?.classList.add('hidden');
        document.getElementById('ef-bq-run')?.classList.remove('hidden');
        paintBulkUiNow();
      }

      async function runBulkQueue(targetQs, { workers = DEFAULT_WORKERS, model = '' } = {}) {
        const keys = getAllKeys();
        if (keys.length === 0) {
          const setup = await openAiSetupPromptModal();
          if (!setup) return;
          await saveKeyPoolToDb([setup.apiKey], { persistLocal: true });
        }
        const activeKeys = getAllKeys();
        if (activeKeys.length === 0) { showToast('Add at least 1 Gemini API key first.', 'error'); return; }

        const chosenModel = model || state.savedGeminiModel || document.getElementById('ai-model')?.value || 'gemini-2.5-flash-lite';
        const effectiveWorkers = Math.max(1, Math.min(MAX_WORKERS, workers, activeKeys.length));
        _bulkState = {
          ..._bulkState,
          running: true,
          stopAfterCurrent: false,
          hasFinishedResult: false,
          abortCtrl: new AbortController(),
          items: targetQs.slice(),
          failedItems: [],
          errorCounts: {},
          lastErrorMsg: '',
          done: 0,
          ok: 0,
          fail: 0,
          startedAt: Date.now(),
          workers: effectiveWorkers
        };

        ensureBulkModalElement({ scopeLabel: _bulkState.scopeLabel });
        document.getElementById('ef-bq-setup')?.classList.add('hidden');
        document.getElementById('ef-bq-run')?.classList.remove('hidden');
        updateBulkUi(true);

        const queue = targetQs.map((q) => ({ q, retries: 0 }));
        const inFlightKeys = new Set();
        const MAX_RETRIES = 2;
        const FLUSH_INTERVAL = 120;
        let sinceFlush = 0;

        const workerFn = async (workerIdx) => {
          while (!_bulkState.stopAfterCurrent && !_bulkState.abortCtrl?.signal?.aborted) {
            const job = queue.shift();
            if (!job) break;
            const qRef = job.q;

            // Wait smoothly if all free keys are momentarily in RPM cooldown (prevents mass-failing 1,000+ Qs!)
            let key = acquireHealthyKey(chosenModel, inFlightKeys);
            if (key && getKeyCooldownRemainingMs(key, chosenModel) > 0) {
              const waitMs = Math.min(25000, getSoonestKeyWaitMs(chosenModel, inFlightKeys));
              if (waitMs > 500) {
                _bulkState.lastErrorMsg = `Rate-limited — cooling down ${Math.ceil(waitMs / 1000)}s before resuming…`;
                updateBulkUi(true);
                try { await abortableBulkSleep(waitMs, _bulkState.abortCtrl.signal); }
                catch { break; }
                _bulkState.lastErrorMsg = '';
                key = acquireHealthyKey(chosenModel, inFlightKeys) || key;
              }
            }
            if (!key) key = activeKeys[workerIdx % activeKeys.length];

            // Gentle per-key pacing (1.4s min spacing on the same key) to prevent instant 429 bursts
            const fp = keyFingerprint(key);
            const lastTs = _keyLastCallTs[fp] || 0;
            const gapNeeded = 1400 - (Date.now() - lastTs);
            if (gapNeeded > 0) {
              try { await abortableBulkSleep(gapNeeded, _bulkState.abortCtrl.signal); }
              catch { break; }
            }
            _keyLastCallTs[fp] = Date.now();
            inFlightKeys.add(key);

            const wasStub = Boolean(qRef._isLightStub);
            const activePracId = state.practiceList?.[state.practiceIndex]?.id || '';
            const shouldReleaseMem = wasStub && qRef.id !== activePracId;
            try {
              if (wasStub && typeof hydrateQuestionsBatch === 'function') {
                await hydrateQuestionsBatch([qRef.id]);
              }
              const res = await generateRichAiSolution(qRef, {
                apiKey: key,
                model: chosenModel,
                mode: 'detailed',
                signal: _bulkState.abortCtrl.signal,
                interactiveFast: false
              });
              qRef.aiSolution = res.solution;
              qRef.aiShortcut = res.shortcut;
              qRef.aiTakeaway = res.takeaway || qRef.aiTakeaway || '';
              qRef.aiKeyMismatch = res.keyMismatchNote || '';
              qRef.aiGeneratedAt = Date.now();
              qRef._hasAiSolution = true;
              if (!qRef.correctAnswer && res.correctAnswer && qRef.type !== 'Subjective') {
                qRef.correctAnswer = res.correctAnswer;
              }
              // Non-blocking save: skip repeated category-tree & 18k-item light-index writes inside tight loop!
              await saveQuestionToDB(qRef, { skipCategories: true, skipLightIndex: true, releaseMemory: shouldReleaseMem });
              _bulkState.ok++;
              _bulkState.done++;
              sinceFlush++;
              if (sinceFlush >= FLUSH_INTERVAL && typeof flushQuestionsLightIndexNow === 'function') {
                sinceFlush = 0;
                flushQuestionsLightIndexNow().catch(() => {});
              }
            } catch (err) {
              if (err?.name === 'AbortError' || _bulkState.abortCtrl?.signal?.aborted) {
                break;
              }
              const msg = String(err?.message || err);
              const isRetryable = (
                Boolean(err?.isModelUnavailable) ||
                /429|rate|quota|exhausted|resource_exhausted|503|500|502|504|overloaded|timeout|network/i.test(msg)
              ) && !/per\s*day|daily|rpd/i.test(msg);
              if (isRetryable && job.retries < MAX_RETRIES && !_bulkState.stopAfterCurrent) {
                job.retries++;
                queue.push(job);
                _bulkState.lastErrorMsg = `Retrying transient error (${categorizeBulkError(msg)})…`;
              } else {
                const cat = categorizeBulkError(msg);
                _bulkState.errorCounts[cat] = (_bulkState.errorCounts[cat] || 0) + 1;
                _bulkState.fail++;
                _bulkState.done++;
                _bulkState.failedItems.push({ q: qRef, error: msg });
              }
            } finally {
              inFlightKeys.delete(key);
              if (shouldReleaseMem) {
                // Keep RAM light on 8GB laptops by releasing temporary image & solution blobs
                delete qRef.imageDataUrl;
                delete qRef.paragraphImageDataUrl;
                delete qRef.solutionImageDataUrl;
                delete qRef.answerKeyImageDataUrl;
                delete qRef.aiSolution;
                delete qRef.aiShortcut;
                delete qRef.aiTakeaway;
                delete qRef.aiKeyMismatch;
                delete qRef.solution;
                qRef._isLightStub = true;
              }
              updateBulkUi(false);
            }
            // Yield back to browser event loop so UI never triggers "Page Unresponsive"
            await new Promise((r) => setTimeout(r, 0));
          }
        };

        await Promise.all(Array.from({ length: effectiveWorkers }, (_, i) => workerFn(i)));
        if (typeof flushQuestionsLightIndexNow === 'function') {
          try { await flushQuestionsLightIndexNow(); } catch {}
        }
        _bulkState.running = false;
        _bulkState.hasFinishedResult = true;
        updateBulkUi(true);
        const topErr = getTopBulkErrorSummary();
        showToast(
          `Bulk AI Solutions finished: ${_bulkState.ok} saved${_bulkState.fail ? `, ${_bulkState.fail} failed${topErr ? ` (${topErr})` : ''}` : ''}!`,
          _bulkState.fail ? 'info' : 'success'
        );
      }

      async function openBulkAiSolnModal({ questions = [], scopeLabel = 'Selection' } = {}) {
        // Never destroy or open a blank Setup modal if a Bulk AI queue is already running!
        if (_bulkState.running) {
          showLiveBulkModal();
          return;
        }
        await loadKeyPoolFromDb();
        document.getElementById('ef-ai-bulk-modal')?.remove();
        _bulkState.scopeLabel = scopeLabel;
        _bulkState.hasFinishedResult = false;
        renderBulkPill();

        const allValid = (questions || []).filter((q) => q && q.id);
        const missingOnly = allValid.filter(isQuestionMissingSol);
        const keyCount = getAllKeys().length;
        const initWorkers = getParallelWorkersCount();

        const setupHtml = `
          <div class="rounded-xl bg-violet-50 border border-violet-200 px-3.5 py-2.5 text-[11px] text-violet-900 leading-relaxed">
            Generates <strong>Detailed step-by-step solutions + Shortcut blocks + diagrams/structures</strong> in 1 call per question. Auto-retries rate limits and saves after every question.
          </div>
          <div class="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            <span class="font-semibold text-slate-700">Missing Solutions</span>
            <span class="font-mono font-bold text-violet-700">${missingOnly.length} / ${allValid.length} Qs</span>
          </div>
          <label class="inline-flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer select-none">
            <input id="ef-bq-include-all" type="checkbox" class="rounded border-slate-300 text-violet-600" />
            <span>Also regenerate questions that already have a solution (${allValid.length} Qs)</span>
          </label>
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-slate-700">Parallel Workers</span>
              <span id="ef-bq-w-lbl" class="font-mono font-bold text-violet-700">${Math.min(initWorkers, Math.max(1, keyCount))} active (${keyCount} key${keyCount === 1 ? '' : 's'})</span>
            </div>
            <input id="ef-bq-w-slider" type="range" min="1" max="${MAX_WORKERS}" step="1" value="${initWorkers}" class="w-full accent-violet-600" />
          </div>
          <div class="flex items-center justify-between pt-1">
            <button type="button" id="ef-bq-keys-btn" class="text-[11px] font-semibold text-violet-600 hover:text-violet-800 underline">Manage API Key Pool (${keyCount})</button>
            <button type="button" id="ef-bq-start-btn" class="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-sm">Start (${missingOnly.length} Qs)</button>
          </div>`;
        ensureBulkModalElement({ scopeLabel, setupHtml });

        const incAll = document.getElementById('ef-bq-include-all');
        const startBtn = document.getElementById('ef-bq-start-btn');
        const wSlider = document.getElementById('ef-bq-w-slider');
        const wLbl = document.getElementById('ef-bq-w-lbl');
        const refreshStartLabel = () => {
          const list = incAll?.checked ? allValid : missingOnly;
          if (startBtn) startBtn.textContent = `Start (${list.length} Qs)`;
        };
        incAll?.addEventListener('change', refreshStartLabel);
        wSlider?.addEventListener('input', async () => {
          const w = Number(wSlider.value) || DEFAULT_WORKERS;
          const kc = getAllKeys().length;
          if (wLbl) wLbl.textContent = `${Math.min(w, Math.max(1, kc))} active (${kc} key${kc === 1 ? '' : 's'})`;
          await saveKeyPoolToDb(getAllKeys(), { workers: w, persistLocal: true });
        });
        document.getElementById('ef-bq-keys-btn')?.addEventListener('click', () => openAiKeyPoolModal());
        startBtn?.addEventListener('click', () => {
          const list = incAll?.checked ? allValid : missingOnly;
          if (list.length === 0) {
            showToast('All questions in this scope already have solutions!', 'info');
            return;
          }
          runBulkQueue(list, { workers: Number(wSlider?.value) || DEFAULT_WORKERS });
        });
      }

      // Render standardized AI Solution + Shortcut + Takeaway panel (shared by Practice & Test Review!)
      function renderAiSolutionBlockHtml(q, { compact = false } = {}) {
        const hasAi = Boolean(String(q.aiSolution || '').trim());
        if (!hasAi) return '';
        const solHtml = window.formatSolutionHtml ? window.formatSolutionHtml(q.aiSolution) : escapeHtml(q.aiSolution);
        const scText = String(q.aiShortcut || '').trim();
        const scHtml = scText ? (window.formatSolutionHtml ? window.formatSolutionHtml(scText) : escapeHtml(scText)) : '';
        const tkText = String(q.aiTakeaway || '').trim();
        const tkHtml = tkText ? (window.formatSolutionHtml ? window.formatSolutionHtml(tkText, { inline: true }) : escapeHtml(tkText)) : '';
        return `
          <div class="space-y-3 ${compact ? 'mt-2.5' : 'mt-3'}">
            <div class="rounded-xl border border-violet-200 bg-violet-50/40 p-4 sm:p-5 space-y-2.5">
              <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-violet-200/60">
                <span class="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-violet-700">✨ AI Detailed Solution</span>
                <button type="button" data-ai-regen-sol class="text-[11px] font-semibold text-violet-700 hover:underline">↻ Regenerate</button>
              </div>
              ${q.aiKeyMismatch ? `<div class="rounded-lg bg-amber-50 border border-amber-300 px-3 py-2 text-[12px] text-amber-900"><strong>⚠ Verify Key:</strong> ${escapeHtml(q.aiKeyMismatch)}</div>` : ''}
              <div class="ef-sol-body text-[13.5px] sm:text-[14.5px] leading-[1.7] text-slate-800">${solHtml}</div>
            </div>
            ${scText ? `
              <div class="rounded-xl border border-amber-300/90 bg-amber-50/80 p-3.5 sm:p-4 space-y-1.5">
                <span class="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800">⚡ Shortcut / Trick</span>
                <div class="ef-sol-body text-[13px] sm:text-[14px] leading-[1.68] text-amber-950">${scHtml}</div>
              </div>` : ''}
            ${tkText ? `
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-[12px] sm:text-[13px] leading-relaxed text-teal-900">
                <span class="min-w-0"><strong>📌 Suggested Takeaway:</strong> ${tkHtml}</span>
                <button type="button" data-ai-save-takeaway class="px-2.5 py-1 rounded-md bg-teal-600 hover:bg-teal-700 text-white font-bold text-[11px] shrink-0">Save Note</button>
              </div>` : ''}
          </div>`;
      }

      // Wire public APIs on window
      window.efAiKeyPool = {
        load: loadKeyPoolFromDb,
        save: saveKeyPoolToDb,
        getAll: getAllKeys,
        acquireHealthyKey,
        markKeyCooldown,
        getParallelWorkersCount,
        openModal: openAiKeyPoolModal,
        parseBulk: parseApiKeysBulk,
        mask: maskApiKey,
        updateBadges: updateKeyPoolBadges
      };
      window.efKeyVault = {
        encrypt: encryptApiKeysWithPasskey,
        decrypt: decryptApiKeysWithPasskey,
        isValid: isValidEncryptedVault,
        promptPasskey: promptPasskeyModal,
        tryUnlockAndSave: tryUnlockVaultAndSave
      };
      window.efExtractVisualBlocks = extractVisualBlocks;
      window.efRenderVisualPlaceholderHtml = renderVisualPlaceholderHtml;
      window.efHydrateAiDiagrams = hydrateAiDiagrams;
      window.efSanitizeAiSvg = sanitizeAiSvg;
      window.efRenderMathPlotSvg = renderMathPlotSvg;
      window.efCompileSafeMathExpr = compileSafeMathExpr;
      window.efGenerateRichAiSolution = generateRichAiSolution;
      window.efRenderAiSolutionBlockHtml = renderAiSolutionBlockHtml;
      window.efBulkAiSolnQueue = {
        open: openBulkAiSolnModal,
        isQuestionMissingSol
      };

      // Boot-time load of multi-key pool
      if (typeof window !== 'undefined') {
        setTimeout(() => { loadKeyPoolFromDb().then(updateKeyPoolBadges).catch(() => {}); }, 250);
      }
    })();
