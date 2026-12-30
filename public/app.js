(() => {
  'use strict';

  const API_BASE = '/api/v1';
  const STORAGE_KEY = 'cpt_session';
  const POLL_INTERVAL_MS = 4000;

  const STEP_FLOW = ['booked', 'picked_up', 'in_transit', 'reached_hub', 'out_for_delivery', 'delivered'];
  const STATUS_LABELS = {
    booked: 'Booked',
    picked_up: 'Picked Up',
    in_transit: 'In Transit',
    reached_hub: 'Reached Hub',
    at_hub: 'At Hub',
    picked_up_from_hub: 'Picked Up from Hub',
    out_for_delivery: 'Out for Delivery',
    delivered: 'Delivered',
    failed: 'Failed',
    cancelled: 'Cancelled'
  };

  const state = {
    token: null,
    refreshToken: null,
    refreshPromise: null,
    user: null,
    currentView: 'track',
    page: 1,
    totalPages: 1,
    shipments: [],
    hubs: [],
    agents: [],
    selectedHubId: null,
    pollTimer: null,
    proofObjectUrls: [],
    openDetailShipmentId: null
  };

  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(val) {
    if (!val) return '—';
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  }

  function statusBadge(status) {
    const label = STATUS_LABELS[status] || status;
    return `<span class="badge badge-${esc(status)}">${esc(label)}</span>`;
  }

  function normCity(v) {
    return String(v || '').trim().toLowerCase();
  }

  function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  function revokeProofUrls() {
    while (state.proofObjectUrls.length) {
      URL.revokeObjectURL(state.proofObjectUrls.pop());
    }
  }

  function saveSession() {
    if (!state.token && !state.refreshToken) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: state.token, refreshToken: state.refreshToken })
    );
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.token || parsed.refreshToken)) {
        state.token = parsed.token || null;
        state.refreshToken = parsed.refreshToken || null;
      }
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  function clearSession() {
    stopPolling();
    revokeProofUrls();
    state.token = null;
    state.refreshToken = null;
    state.user = null;
    state.shipments = [];
    state.hubs = [];
    state.agents = [];
    state.selectedHubId = null;
    state.openDetailShipmentId = null;
    saveSession();
    renderAuthUI();
    switchView('track');
  }

  async function tryRefresh() {
    if (!state.refreshToken) return false;
    if (state.refreshPromise) return state.refreshPromise;
    state.refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: state.refreshToken })
        });
        if (!res.ok) return false;
        const data = await res.json();
        state.token = data.token;
        state.refreshToken = data.refreshToken;
        saveSession();
        return true;
      } catch {
        return false;
      } finally {
        state.refreshPromise = null;
      }
    })();
    return state.refreshPromise;
  }

  function canRefreshPath(path) {
    return path !== '/auth/login' && path !== '/auth/register' && path !== '/auth/refresh';
  }

  async function api(path, options = {}, retried = false) {
    const headers = new Headers(options.headers || {});
    if (state.token) headers.set('Authorization', `Bearer ${state.token}`);
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${API_BASE}${path}`, { ...options, headers });

    if (res.status === 401 && !retried && state.refreshToken && canRefreshPath(path)) {
      const refreshed = await tryRefresh();
      if (refreshed) return api(path, options, true);
      clearSession();
      throw new Error('Session expired. Please sign in again.');
    }

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = data && typeof data === 'object' ? data.message : 'Request failed';
      const err = new Error(msg || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function fetchProtectedBlob(path) {
    let res = await fetch(`${API_BASE}${path}`, {
      headers: state.token ? { Authorization: `Bearer ${state.token}` } : {}
    });
    if (res.status === 401 && state.refreshToken) {
      const refreshed = await tryRefresh();
      if (refreshed) {
        res = await fetch(`${API_BASE}${path}`, {
          headers: { Authorization: `Bearer ${state.token}` }
        });
      }
    }
    if (!res.ok) throw new Error('Unable to load delivery photo');
    return res.blob();
  }

  async function renderProofPhoto(containerEl, photoUrl) {
    try {
      const path = photoUrl.replace(/^\/api\/v1/, '');
      const blob = await fetchProtectedBlob(path);
      const url = URL.createObjectURL(blob);
      state.proofObjectUrls.push(url);
      containerEl.innerHTML = `<img class="proof-photo" src="${url}" alt="Proof of delivery photo" />`;
    } catch {
      containerEl.innerHTML = '<p class="muted small">Proof photo unavailable.</p>';
    }
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
    if (id === 'detailModal') {
      state.openDetailShipmentId = null;
      revokeProofUrls();
    }
  }

  function switchAuthTab(tab) {
    const isLogin = tab === 'login';
    $('tabLogin').classList.toggle('active', isLogin);
    $('tabRegister').classList.toggle('active', !isLogin);
    $('loginForm').classList.toggle('hidden', !isLogin);
    $('registerForm').classList.toggle('hidden', isLogin);
    $('authModalTitle').textContent = isLogin ? 'Sign in' : 'Register (Sender)';
  }

  function renderAuthUI() {
    const loggedIn = Boolean(state.user);
    $('guestActions').classList.toggle('hidden', loggedIn);
    $('userActions').classList.toggle('hidden', !loggedIn);

    if (loggedIn) {
      const roleLabel = state.user.role.replace('_', ' ');
      $('userChip').textContent = `${state.user.name} · ${roleLabel}`;
    }

    document.querySelectorAll('.nav-btn.auth-only').forEach((btn) => {
      if (!loggedIn) {
        btn.classList.add('hidden');
        return;
      }
      const roles = (btn.dataset.roles || '').split(',').filter(Boolean);
      btn.classList.toggle('hidden', roles.length > 0 && !roles.includes(state.user.role));
    });

    const isSender = loggedIn && state.user.role === 'sender';
    $('openBookModalBtn').classList.toggle('hidden', !isSender);
    $('importUploadCard').classList.toggle('hidden', !isSender);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    if (!state.user) return;
    state.pollTimer = setInterval(() => {
      if (!state.user || document.hidden) return;
      const modalOpen = Boolean(document.querySelector('.modal-backdrop:not(.hidden)'));
      if (state.currentView === 'shipments' && !modalOpen) loadShipments(true);
      if (state.currentView === 'hubs' && !modalOpen) loadHubs(true);
      if (state.currentView === 'agents' && !modalOpen) loadAgentsView(true);
      if (state.currentView === 'agent-ops' && !modalOpen) loadMyAgentJobs(true);
    }, POLL_INTERVAL_MS);
  }

  function switchView(viewName) {
    state.currentView = viewName;
    document.querySelectorAll('.view').forEach((el) => el.classList.add('hidden'));
    const target = $(`view-${viewName}`);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'shipments') loadShipments();
    if (viewName === 'hubs') loadHubs();
    if (viewName === 'agents') loadAgentsView();
    if (viewName === 'agent-ops') loadMyAgentJobs();
  }

  /* ---------- HEALTH ---------- */
  async function checkHealth() {
    const pill = $('healthPill');
    const text = $('healthText');
    try {
      const data = await api('/health');
      const ok = data.status === 'ok' && data.database === 'connected';
      pill.className = `health-pill ${ok ? 'ok' : 'error'}`;
      text.textContent = ok ? 'API & DB Online' : 'DB Disconnected';
    } catch {
      pill.className = 'health-pill error';
      text.textContent = 'API Offline';
    }
  }

  /* ---------- AUTH ---------- */
  async function bootstrapAuth() {
    loadSession();
    if (!state.token && !state.refreshToken) {
      renderAuthUI();
      return;
    }
    if (!state.token && state.refreshToken) {
      const refreshed = await tryRefresh();
      if (!refreshed) {
        clearSession();
        return;
      }
    }
    try {
      state.user = await api('/auth/me');
      renderAuthUI();
      startPolling();
      if (state.user.role === 'delivery_agent') switchView('agent-ops');
      else switchView('shipments');
    } catch {
      clearSession();
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    try {
      const data = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: $('loginEmail').value.trim(),
          password: $('loginPassword').value
        })
      });
      state.token = data.token;
      state.refreshToken = data.refreshToken;
      saveSession();
      state.user = await api('/auth/me');
      renderAuthUI();
      startPolling();
      closeModal('authModal');
      $('loginForm').reset();
      toast(`Welcome back, ${state.user.name}!`, 'success');
      if (state.user.role === 'delivery_agent') switchView('agent-ops');
      else switchView('shipments');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    try {
      const email = $('regEmail').value.trim();
      const password = $('regPassword').value;
      await api('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: $('regName').value.trim(),
          email,
          password
        })
      });
      $('registerForm').reset();
      $('loginEmail').value = email;
      $('loginPassword').value = password;
      switchAuthTab('login');
      toast('Account created! Please sign in.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- PUBLIC TRACKING ---------- */
  function mapStatusToStepIndex(status) {
    if (status === 'at_hub') return STEP_FLOW.indexOf('reached_hub');
    if (status === 'picked_up_from_hub') return STEP_FLOW.indexOf('reached_hub');
    if (status === 'failed') return STEP_FLOW.indexOf('out_for_delivery');
    return STEP_FLOW.indexOf(status);
  }

  function renderStepper(status) {
    const idx = mapStatusToStepIndex(status);
    return `<div class="stepper">${STEP_FLOW.map((step, i) => {
      let cls = 'step';
      if (idx >= 0) {
        if (i < idx) cls += ' done';
        else if (i === idx) cls += ' current';
      }
      return `
        <div class="${cls}">
          <div class="step-dot">${i + 1}</div>
          <div class="step-label">${esc(STATUS_LABELS[step])}</div>
        </div>
      `;
    }).join('')}</div>`;
  }

  async function handleTrack(e) {
    e.preventDefault();
    const num = $('trackInput').value.trim();
    const container = $('trackResult');
    if (!num) return;
    try {
      const data = await api(`/tracking/${encodeURIComponent(num)}`);
      const eventsHtml = data.events && data.events.length
        ? `<ul class="timeline">${data.events.map((ev) => `
            <li>
              <strong>${esc(STATUS_LABELS[ev.status] || ev.status)}</strong>${ev.location ? ` &mdash; ${esc(ev.location)}` : ''}
              <div class="timeline-meta">${esc(fmtDate(ev.createdAt))}</div>
            </li>
          `).join('')}</ul>`
        : '<p class="muted small">No tracking events recorded yet.</p>';

      container.innerHTML = `
        <div class="page-header" style="margin-bottom:10px;">
          <div>
            <p class="muted small">Tracking Number</p>
            <h3 class="mono" style="margin:0;">${esc(data.trackingNumber)}</h3>
          </div>
          ${statusBadge(data.status)}
        </div>
        ${renderStepper(data.status)}
        <div class="detail-grid">
          <div class="detail-item"><span>Route</span><strong>${esc(data.origin)} &rarr; ${esc(data.destination)}</strong></div>
          <div class="detail-item"><span>Current Hub</span><strong>${esc(data.currentHub ? `${data.currentHub.code} · ${data.currentHub.city}` : '—')}</strong></div>
          <div class="detail-item"><span>Destination Hub</span><strong>${esc(data.destinationHub ? `${data.destinationHub.code} · ${data.destinationHub.city}` : '—')}</strong></div>
          <div class="detail-item"><span>Last Updated</span><strong>${esc(fmtDate(data.updatedAt))}</strong></div>
        </div>
        <h3>Tracking History</h3>
        ${eventsHtml}
      `;
      container.classList.remove('hidden');
    } catch (err) {
      container.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
      container.classList.remove('hidden');
    }
  }

  /* ---------- SHIPMENTS (SENDER / ADMIN) ---------- */
  async function loadShipments(silent = false) {
    if (!state.user) return;
    const [sort, order] = $('searchSort').value.split(':');
    const params = new URLSearchParams({
      page: String(state.page),
      limit: '12',
      sort,
      order
    });
    const q = $('searchQ').value.trim();
    const status = $('searchStatus').value;
    const origin = $('searchOrigin').value.trim();
    const dest = $('searchDest').value.trim();
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    if (origin) params.set('origin', origin);
    if (dest) params.set('destination', dest);

    $('shipmentsTitle').textContent = state.user.role === 'admin' ? 'All Shipments' : 'My Shipments';
    $('shipmentsSubtitle').textContent =
      state.user.role === 'admin'
        ? 'Monitor all bookings, assign pickup & destination agents, and inspect audit history (auto-refreshes every 4s).'
        : 'Book parcels, track status history automatically every 4s, and view proof of delivery.';

    try {
      const data = await api(`/shipments?${params.toString()}`);
      state.shipments = data.items || [];
      state.page = data.page || 1;
      state.totalPages = Math.max(1, data.totalPages || 1);
      renderShipmentStats(data.total || 0, state.shipments);
      renderShipmentsTable(state.shipments);
      $('pageInfo').textContent = `Page ${state.page} of ${state.totalPages} (${data.total} total)`;
      $('prevPageBtn').disabled = state.page <= 1;
      $('nextPageBtn').disabled = state.page >= state.totalPages;
    } catch (err) {
      if (!silent) toast(err.message, 'error');
    }
  }

  function renderShipmentStats(total, items) {
    const counts = { booked: 0, awaiting: 0, inProgress: 0, delivered: 0 };
    items.forEach((s) => {
      if (s.status === 'booked') counts.booked++;
      else if (s.assignmentStage === 'awaiting_final_assignment') counts.awaiting++;
      else if (s.status === 'delivered') counts.delivered++;
      else if (s.status !== 'cancelled') counts.inProgress++;
    });
    $('shipmentStats').innerHTML = `
      <div class="stat-card"><div class="stat-label">Total Matching</div><div class="stat-value">${esc(total)}</div></div>
      <div class="stat-card"><div class="stat-label">New Bookings (page)</div><div class="stat-value">${esc(counts.booked)}</div></div>
      <div class="stat-card"><div class="stat-label">Awaiting Hub Handover</div><div class="stat-value">${esc(counts.awaiting)}</div></div>
      <div class="stat-card"><div class="stat-label">Delivered (page)</div><div class="stat-value">${esc(counts.delivered)}</div></div>
    `;
  }

  function renderShipmentsTable(items) {
    const body = $('shipmentsBody');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty-cell">No shipments found.</td></tr>';
      return;
    }
    body.innerHTML = items.map((s) => {
      const canEdit = s.status === 'booked' && s.assignmentStage === 'unassigned';
      const hubText = s.currentHub ? `${s.currentHub.code} (${s.currentHub.city})` : '—';
      const agentText = s.assignedAgent && s.assignedAgent.user
        ? s.assignedAgent.user.name
        : s.assignmentStage === 'awaiting_final_assignment'
          ? 'Awaiting final agent'
          : 'Unassigned';
      return `
        <tr>
          <td class="mono">${esc(s.trackingNumber)}</td>
          <td>${esc(s.receiverName)}</td>
          <td>${esc(s.origin)} &rarr; ${esc(s.destination)}</td>
          <td class="small">${esc(hubText)}<div class="muted">${esc(agentText)}</div></td>
          <td>${statusBadge(s.status)}</td>
          <td class="small muted">${esc(new Date(s.createdAt).toLocaleDateString())}</td>
          <td>
            <div class="inline-actions">
              <button class="btn btn-ghost btn-sm" data-action="view-shipment" data-id="${esc(s._id)}" type="button">Details</button>
              ${canEdit ? `<button class="btn btn-ghost btn-sm" data-action="edit-shipment" data-id="${esc(s._id)}" type="button">Edit</button>` : ''}
              ${s.status === 'booked' ? `<button class="btn btn-danger btn-sm" data-action="cancel-shipment" data-id="${esc(s._id)}" type="button">Cancel</button>` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function openBookModal() {
    $('editShipmentId').value = '';
    $('shipmentForm').reset();
    $('shipmentFormTitle').textContent = 'Book New Parcel';
    $('shipmentFormSubmit').textContent = 'Book Parcel';
    openModal('shipmentFormModal');
  }

  function openEditShipmentModal(id) {
    const s = state.shipments.find((x) => x._id === id);
    if (!s) return;
    $('editShipmentId').value = s._id;
    $('shReceiverName').value = s.receiverName;
    $('shReceiverPhone').value = s.receiverPhone;
    $('shOrigin').value = s.origin;
    $('shDestination').value = s.destination;
    $('shAddress').value = s.deliveryAddress;
    $('shWeight').value = s.weightKg;
    $('shipmentFormTitle').textContent = `Edit ${s.trackingNumber}`;
    $('shipmentFormSubmit').textContent = 'Save Changes';
    openModal('shipmentFormModal');
  }

  async function handleShipmentSubmit(e) {
    e.preventDefault();
    const id = $('editShipmentId').value;
    const payload = {
      receiverName: $('shReceiverName').value.trim(),
      receiverPhone: $('shReceiverPhone').value.trim(),
      origin: $('shOrigin').value.trim(),
      destination: $('shDestination').value.trim(),
      deliveryAddress: $('shAddress').value.trim(),
      weightKg: Number($('shWeight').value)
    };
    try {
      if (id) {
        await api(`/shipments/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('Shipment updated.', 'success');
      } else {
        const created = await api('/shipments', { method: 'POST', body: JSON.stringify(payload) });
        toast(`Booked ${created.trackingNumber}`, 'success');
      }
      closeModal('shipmentFormModal');
      loadShipments();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function cancelShipment(id) {
    if (!confirm('Cancel this booked shipment?')) return;
    try {
      await api(`/shipments/${id}/cancel`, { method: 'PATCH' });
      toast('Shipment cancelled.', 'success');
      loadShipments();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- SHIPMENT DETAIL (SENDER / ADMIN) ---------- */
  function renderAssignmentHistory(history) {
    if (!history || !history.length) {
      return '<p class="muted small">No agent assignments yet.</p>';
    }
    return `<ul class="history-list">${history.map((h) => {
      const legLabel = h.leg === 'pickup' ? 'Pickup Leg' : 'Final-Delivery Leg';
      const agentName = h.agent && h.agent.user ? h.agent.user.name : 'Agent';
      const hubText = h.hub ? `${h.hub.code} (${h.hub.city})` : 'Hub';
      return `
        <li class="history-item">
          <div class="inline-actions" style="justify-content:space-between;">
            <strong>${esc(legLabel)} &mdash; ${esc(agentName)}</strong>
            <span class="badge ${h.status === 'completed' ? 'badge-completed' : 'badge-active'}">${esc(h.status)}</span>
          </div>
          <div class="timeline-meta">
            Hub: ${esc(hubText)} &middot; Assigned: ${esc(fmtDate(h.assignedAt))}
            ${h.completedAt ? ` &middot; Completed: ${esc(fmtDate(h.completedAt))}` : ''}
          </div>
        </li>
      `;
    }).join('')}</ul>`;
  }

  async function openShipmentDetail(id) {
    revokeProofUrls();
    state.openDetailShipmentId = id;
    try {
      const [shipment, events] = await Promise.all([
        api(`/shipments/${id}`),
        api(`/shipments/${id}/events`)
      ]);
      let proof = null;
      try {
        proof = await api(`/shipments/${id}/proof`);
      } catch (err) {
        if (err.status !== 404) throw err;
      }

      let assignHtml = '';
      if (state.user.role === 'admin') {
        const canAssignPickup = shipment.status === 'booked' && !shipment.assignedAgent;
        const canAssignFinal =
          (shipment.status === 'reached_hub' || shipment.status === 'at_hub') &&
          !shipment.assignedAgent;

        if (canAssignPickup || canAssignFinal) {
          const [agents, hubs] = await Promise.all([api('/agents'), api('/hubs')]);
          state.agents = agents;
          state.hubs = hubs;
          const targetCity = canAssignPickup ? shipment.origin : shipment.destination;
          const eligibleAgents = agents.filter((a) => {
            if (!a.active || !a.hub) return false;
            if (normCity(a.hub.city) !== normCity(targetCity)) return false;
            if (canAssignFinal && shipment.currentHub && String(a.hub._id) !== String(shipment.currentHub._id)) {
              return false;
            }
            return true;
          });
          const destHubs = hubs.filter((h) => normCity(h.city) === normCity(shipment.destination));

          const agentOptions = eligibleAgents.length
            ? eligibleAgents.map((a) => {
                const name = a.user ? a.user.name : 'Agent';
                const load = a.activeWorkload ? `${a.activeWorkload} active` : 'Available';
                return `<option value="${esc(a._id)}">${esc(name)} — ${esc(a.hub.code)} (${esc(load)})</option>`;
              }).join('')
            : '';

          const destHubSelect = canAssignPickup && destHubs.length
            ? `
              <label>Destination Hub (${esc(shipment.destination)})
                <select id="assignDestHubSelect">
                  ${destHubs.map((h) => {
                    const sel = shipment.destinationHub && String(shipment.destinationHub._id) === String(h._id) ? 'selected' : '';
                    return `<option value="${esc(h._id)}" ${sel}>${esc(h.code)} — ${esc(h.name)}</option>`;
                  }).join('')}
                </select>
              </label>
            `
            : '';

          assignHtml = `
            <div class="section-divider">
              <h4>${canAssignPickup ? `Assign Pickup Agent (${esc(shipment.origin)})` : `Assign Final-Delivery Agent (${esc(shipment.destination)})`}</h4>
              ${eligibleAgents.length
                ? `
                  <form id="assignAgentForm" class="stack-form" data-id="${esc(shipment._id)}">
                    <div class="form-row">
                      <label>Eligible Agent
                        <select id="assignAgentSelect" required>
                          <option value="">Select agent…</option>
                          ${agentOptions}
                        </select>
                      </label>
                      ${destHubSelect}
                    </div>
                    <button class="btn btn-secondary btn-sm" type="submit" style="align-self:flex-start;">
                      ${canAssignPickup ? 'Assign Pickup Agent' : 'Assign Final-Delivery Agent'}
                    </button>
                  </form>
                `
                : `<p class="muted small">No active delivery agents found for ${esc(targetCity)}. Add one in the <strong>Agents</strong> tab first.</p>`}
            </div>
          `;
        } else if (shipment.status !== 'delivered' && shipment.status !== 'cancelled') {
          assignHtml = `
            <div class="section-divider">
              <div class="notice-box">
                Routine tracking updates and proof-of-delivery uploads must be completed by the assigned delivery agent in their <strong>My Jobs</strong> portal.
              </div>
            </div>
          `;
        }
      }

      const proofHtml = proof
        ? `
          <div class="section-divider">
            <h4>Proof of Delivery</h4>
            <div class="detail-grid">
              <div class="detail-item"><span>Received By</span><strong>${esc(proof.receivedBy)}</strong></div>
              <div class="detail-item"><span>Recorded At</span><strong>${esc(fmtDate(proof.createdAt))}</strong></div>
              <div class="detail-item"><span>Note</span><strong>${esc(proof.note || '—')}</strong></div>
            </div>
            ${proof.hasPhoto ? '<div id="detailProofPhotoWrap"><p class="muted small">Loading delivery photo…</p></div>' : ''}
          </div>
        `
        : '';

      const eventsHtml = events.length
        ? `<ul class="timeline">${events.map((ev) => `
            <li>
              <strong>${esc(STATUS_LABELS[ev.status] || ev.status)}</strong> &mdash; ${esc(ev.location)}
              ${ev.hub ? `<span class="muted small"> (${esc(ev.hub.code)})</span>` : ''}
              <div class="timeline-meta">${esc(fmtDate(ev.createdAt))}${ev.note ? ' · ' + esc(ev.note) : ''}</div>
            </li>
          `).join('')}</ul>`
        : '<p class="muted small">No tracking events recorded yet.</p>';

      $('detailModalTitle').textContent = shipment.trackingNumber;
      $('detailModalBody').innerHTML = `
        <div class="inline-actions" style="margin-bottom:12px; flex-wrap:wrap;">
          ${statusBadge(shipment.status)}
          <span class="badge badge-inactive">${esc(shipment.assignmentStage.replace(/_/g, ' '))}</span>
          <span class="mono muted">ID: ${esc(shipment._id)}</span>
        </div>
        ${renderStepper(shipment.status)}
        <div class="detail-grid">
          <div class="detail-item"><span>Receiver</span><strong>${esc(shipment.receiverName)} (${esc(shipment.receiverPhone)})</strong></div>
          <div class="detail-item"><span>Route</span><strong>${esc(shipment.origin)} &rarr; ${esc(shipment.destination)}</strong></div>
          <div class="detail-item"><span>Current Hub</span><strong>${esc(shipment.currentHub ? `${shipment.currentHub.code} · ${shipment.currentHub.city}` : '—')}</strong></div>
          <div class="detail-item"><span>Destination Hub</span><strong>${esc(shipment.destinationHub ? `${shipment.destinationHub.code} · ${shipment.destinationHub.city}` : '—')}</strong></div>
          <div class="detail-item"><span>Address</span><strong>${esc(shipment.deliveryAddress)}</strong></div>
          <div class="detail-item"><span>Weight</span><strong>${esc(shipment.weightKg)} kg</strong></div>
        </div>
        <h4>Tracking Events</h4>
        ${eventsHtml}
        <div class="section-divider">
          <h4>Handover &amp; Assignment History</h4>
          ${renderAssignmentHistory(shipment.assignmentHistory)}
        </div>
        ${assignHtml}
        ${proofHtml}
      `;

      const assignForm = $('assignAgentForm');
      if (assignForm) {
        assignForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const body = { agentId: $('assignAgentSelect').value };
          const destEl = $('assignDestHubSelect');
          if (destEl && destEl.value) body.destinationHubId = destEl.value;
          try {
            await api(`/shipments/${id}/assign`, {
              method: 'PATCH',
              body: JSON.stringify(body)
            });
            toast('Agent assigned successfully.', 'success');
            openShipmentDetail(id);
            loadShipments(true);
            if (state.currentView === 'hubs' && state.selectedHubId) loadHubOverview(state.selectedHubId);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }

      if (proof && proof.hasPhoto) {
        renderProofPhoto($('detailProofPhotoWrap'), proof.photoUrl);
      }

      openModal('detailModal');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- CSV IMPORT ---------- */
  function renderImportJob(job) {
    const errorsHtml = job.rowErrors && job.rowErrors.length
      ? `
        <div class="section-divider">
          <h4>Row Errors (${esc(job.rowErrors.length)})</h4>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Row</th><th>Message</th></tr></thead>
              <tbody>${job.rowErrors.map((e) => `<tr><td>${esc(e.row)}</td><td>${esc(e.message)}</td></tr>`).join('')}</tbody>
            </table>
          </div>
        </div>
      `
      : '';

    $('importResult').innerHTML = `
      <div class="page-header" style="margin-bottom:10px;">
        <div>
          <p class="muted small">Import Job ID</p>
          <h3 class="mono" style="margin:0;">${esc(job._id)}</h3>
        </div>
        ${statusBadge(job.status)}
      </div>
      <div class="stats-grid" style="margin-bottom:0;">
        <div class="stat-card"><div class="stat-label">Total Rows</div><div class="stat-value">${esc(job.totalRows)}</div></div>
        <div class="stat-card"><div class="stat-label">Imported</div><div class="stat-value">${esc(job.imported)}</div></div>
        <div class="stat-card"><div class="stat-label">Rejected</div><div class="stat-value">${esc(job.rejected)}</div></div>
      </div>
      ${job.failureReason ? `<p class="muted small" style="margin-top:12px;">${esc(job.failureReason)}</p>` : ''}
      ${errorsHtml}
    `;
    $('importResult').classList.remove('hidden');
  }

  async function handleImportSubmit(e) {
    e.preventDefault();
    const file = $('csvFileInput').files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('file', file);
    $('importSubmitBtn').disabled = true;
    $('importSubmitBtn').textContent = 'Uploading…';
    try {
      const job = await api('/shipments/import', { method: 'POST', body: formData });
      renderImportJob(job);
      toast(`Imported ${job.imported} shipment(s).`, 'success');
    } catch (err) {
      if (err.data && err.data._id) renderImportJob(err.data);
      toast(err.message, 'error');
    } finally {
      $('importSubmitBtn').disabled = false;
      $('importSubmitBtn').textContent = 'Upload & Import';
    }
  }

  async function handleImportLookup(e) {
    e.preventDefault();
    const id = $('importJobIdInput').value.trim();
    try {
      const job = await api(`/imports/${encodeURIComponent(id)}`);
      renderImportJob(job);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- HUBS & HUB OPERATIONS (ADMIN) ---------- */
  async function loadHubs(silent = false) {
    try {
      state.hubs = await api('/hubs');
      const body = $('hubsBody');
      if (!state.hubs.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty-cell">No active hubs yet.</td></tr>';
        $('hubSelectorTabs').innerHTML = '';
        $('hubOverviewContent').innerHTML = '<p class="muted small">Create a hub first to monitor operations.</p>';
        return;
      }
      body.innerHTML = state.hubs.map((h) => `
        <tr>
          <td class="mono">${esc(h.code)}</td>
          <td><strong>${esc(h.name)}</strong></td>
          <td>${esc(h.city)}</td>
          <td class="small muted">${esc(h.address)}</td>
          <td>
            <div class="inline-actions">
              <button class="btn btn-ghost btn-sm" data-action="select-hub" data-id="${esc(h._id)}" type="button">Inspect</button>
              <button class="btn btn-ghost btn-sm" data-action="edit-hub" data-id="${esc(h._id)}" type="button">Edit</button>
              <button class="btn btn-danger btn-sm" data-action="delete-hub" data-id="${esc(h._id)}" type="button">Deactivate</button>
            </div>
          </td>
        </tr>
      `).join('');

      if (!state.selectedHubId || !state.hubs.some((h) => h._id === state.selectedHubId)) {
        state.selectedHubId = state.hubs[0]._id;
      }

      $('hubSelectorTabs').innerHTML = state.hubs.map((h) => `
        <button class="hub-pill ${h._id === state.selectedHubId ? 'active' : ''}" data-hub-id="${esc(h._id)}" type="button">
          ${esc(h.code)} &middot; ${esc(h.city)}
        </button>
      `).join('');

      await loadHubOverview(state.selectedHubId, silent);
    } catch (err) {
      if (!silent) toast(err.message, 'error');
    }
  }

  async function loadHubOverview(hubId, silent = false) {
    try {
      const data = await api(`/hubs/${hubId}/overview`);
      const availableOptions = data.agents.map((a) => {
        const name = a.user ? a.user.name : 'Agent';
        const load = a.activeWorkload ? `${a.activeWorkload} active` : 'Available';
        return `<option value="${esc(a._id)}">${esc(name)} (${esc(load)})</option>`;
      }).join('');

      const pendingHtml = data.pendingAssignments.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Tracking #</th><th>Route</th><th>Status</th><th>Assign Final-Delivery Agent</th></tr></thead>
            <tbody>
              ${data.pendingAssignments.map((p) => `
                <tr>
                  <td class="mono">${esc(p.trackingNumber)}</td>
                  <td>${esc(p.origin)} &rarr; ${esc(p.destination)}</td>
                  <td>${statusBadge(p.status)}</td>
                  <td>
                    ${data.agents.length
                      ? `<form class="inline-form hub-assign-form" data-shipment-id="${esc(p._id)}">
                          <select required style="min-width:190px; flex:1;">
                            <option value="">Select agent…</option>
                            ${availableOptions}
                          </select>
                          <button class="btn btn-secondary btn-sm" type="submit">Assign</button>
                        </form>`
                      : '<span class="muted small">No active agents at this hub</span>'}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table></div>`
        : '<p class="muted small">No parcels awaiting final-delivery assignment at this hub.</p>';

      const parcelsHtml = data.currentParcels.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Tracking #</th><th>Receiver</th><th>Route</th><th>Stage</th><th>Status</th><th>Assigned Agent</th></tr></thead>
            <tbody>
              ${data.currentParcels.map((p) => `
                <tr>
                  <td class="mono">${esc(p.trackingNumber)}</td>
                  <td>${esc(p.receiverName)}</td>
                  <td>${esc(p.origin)} &rarr; ${esc(p.destination)}</td>
                  <td class="small">${esc(p.assignmentStage.replace(/_/g, ' '))}</td>
                  <td>${statusBadge(p.status)}</td>
                  <td class="small">${esc(p.assignedAgent && p.assignedAgent.user ? p.assignedAgent.user.name : '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table></div>`
        : '<p class="muted small">No active parcels currently at this hub.</p>';

      const agentsHtml = data.agents.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Agent</th><th>Phone</th><th>Active Workload</th><th>Availability</th></tr></thead>
            <tbody>
              ${data.agents.map((a) => `
                <tr>
                  <td><strong>${esc(a.user ? a.user.name : '—')}</strong><div class="muted small">${esc(a.user ? a.user.email : '')}</div></td>
                  <td class="mono">${esc(a.phone)}</td>
                  <td>${esc(a.activeWorkload)}</td>
                  <td><span class="badge ${a.activeWorkload === 0 ? 'badge-active' : 'badge-out_for_delivery'}">${a.activeWorkload === 0 ? 'Available' : 'Busy'}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table></div>`
        : '<p class="muted small">No active agents assigned to this hub.</p>';

      $('hubOverviewContent').innerHTML = `
        <div class="stats-grid">
          <div class="stat-card"><div class="stat-label">Parcels at Hub</div><div class="stat-value">${esc(data.currentParcels.length)}</div></div>
          <div class="stat-card"><div class="stat-label">Pending Handover</div><div class="stat-value">${esc(data.pendingAssignments.length)}</div></div>
          <div class="stat-card"><div class="stat-label">Available Agents</div><div class="stat-value">${esc(data.availableAgents.length)}</div></div>
          <div class="stat-card"><div class="stat-label">Total Active Agents</div><div class="stat-value">${esc(data.agents.length)}</div></div>
        </div>
        <h4>Pending Final-Delivery Assignments</h4>
        ${pendingHtml}
        <div class="section-divider">
          <h4>All Active Parcels at ${esc(data.hub.name)}</h4>
          ${parcelsHtml}
        </div>
        <div class="section-divider">
          <h4>Agents &amp; Workload at ${esc(data.hub.code)}</h4>
          ${agentsHtml}
        </div>
      `;

      $('hubOverviewContent').querySelectorAll('.hub-assign-form').forEach((form) => {
        form.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const shipmentId = form.dataset.shipmentId;
          const agentId = form.querySelector('select').value;
          try {
            await api(`/shipments/${shipmentId}/assign`, {
              method: 'PATCH',
              body: JSON.stringify({ agentId })
            });
            toast('Final-delivery agent assigned.', 'success');
            loadHubOverview(hubId);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      if (!silent) toast(err.message, 'error');
    }
  }

  function openHubModal(hub = null) {
    $('hubForm').reset();
    $('editHubId').value = hub ? hub._id : '';
    $('hubModalTitle').textContent = hub ? `Edit ${hub.code}` : 'Add Hub';
    if (hub) {
      $('hubCode').value = hub.code;
      $('hubCity').value = hub.city;
      $('hubName').value = hub.name;
      $('hubAddress').value = hub.address;
    }
    openModal('hubModal');
  }

  async function handleHubSubmit(e) {
    e.preventDefault();
    const id = $('editHubId').value;
    const payload = {
      code: $('hubCode').value.trim(),
      city: $('hubCity').value.trim(),
      name: $('hubName').value.trim(),
      address: $('hubAddress').value.trim()
    };
    try {
      if (id) {
        await api(`/hubs/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('Hub updated.', 'success');
      } else {
        const created = await api('/hubs', { method: 'POST', body: JSON.stringify(payload) });
        state.selectedHubId = created._id;
        toast('Hub created.', 'success');
      }
      closeModal('hubModal');
      loadHubs();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function deactivateHub(id) {
    if (!confirm('Deactivate this hub?')) return;
    try {
      await api(`/hubs/${id}`, { method: 'DELETE' });
      toast('Hub deactivated.', 'success');
      if (state.selectedHubId === id) state.selectedHubId = null;
      loadHubs();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- AGENTS (ADMIN) ---------- */
  async function loadAgentsView(silent = false) {
    try {
      const [agents, hubs] = await Promise.all([api('/agents'), api('/hubs')]);
      state.agents = agents;
      state.hubs = hubs;
      const body = $('agentsBody');
      if (!agents.length) {
        body.innerHTML = '<tr><td colspan="7" class="empty-cell">No delivery agents yet.</td></tr>';
        return;
      }
      body.innerHTML = agents.map((a) => `
        <tr>
          <td><strong>${esc(a.user ? a.user.name : '—')}</strong></td>
          <td>${esc(a.user ? a.user.email : '—')}</td>
          <td class="mono">${esc(a.phone)}</td>
          <td>${esc(a.hub ? `${a.hub.code} · ${a.hub.city}` : '—')}</td>
          <td><span class="badge ${a.activeWorkload === 0 ? 'badge-active' : 'badge-out_for_delivery'}">${esc(a.activeWorkload || 0)} active</span></td>
          <td><span class="badge ${a.active ? 'badge-active' : 'badge-inactive'}">${a.active ? 'Active' : 'Inactive'}</span></td>
          <td>
            <button class="btn btn-ghost btn-sm" data-action="edit-agent" data-id="${esc(a._id)}" type="button">Edit</button>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      if (!silent) toast(err.message, 'error');
    }
  }

  function openAgentModal(agent = null) {
    $('agentForm').reset();
    $('editAgentId').value = agent ? agent._id : '';
    $('agentModalTitle').textContent = agent ? 'Edit Delivery Agent' : 'Add Delivery Agent';
    $('agentCreateOnly').classList.toggle('hidden', Boolean(agent));
    $('agentActiveWrap').classList.toggle('hidden', !agent);

    ['agentName', 'agentEmail', 'agentPassword'].forEach((id) => {
      $(id).required = !agent;
    });

    $('agentHub').innerHTML = state.hubs.map((h) => {
      const selected = agent && agent.hub && agent.hub._id === h._id ? 'selected' : '';
      return `<option value="${esc(h._id)}" ${selected}>${esc(h.code)} — ${esc(h.name)} (${esc(h.city)})</option>`;
    }).join('');

    if (agent) {
      $('agentPhone').value = agent.phone;
      $('agentActive').checked = Boolean(agent.active);
    }
    openModal('agentModal');
  }

  async function handleAgentSubmit(e) {
    e.preventDefault();
    const id = $('editAgentId').value;
    try {
      if (id) {
        await api(`/agents/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            phone: $('agentPhone').value.trim(),
            hub: $('agentHub').value,
            active: $('agentActive').checked
          })
        });
        toast('Agent updated.', 'success');
      } else {
        await api('/agents', {
          method: 'POST',
          body: JSON.stringify({
            name: $('agentName').value.trim(),
            email: $('agentEmail').value.trim(),
            password: $('agentPassword').value,
            phone: $('agentPhone').value.trim(),
            hub: $('agentHub').value
          })
        });
        toast('Delivery agent created.', 'success');
      }
      closeModal('agentModal');
      loadAgentsView();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ---------- DELIVERY AGENT PORTAL (MY JOBS) ---------- */
  function buildJobCard(job, leg) {
    const destHubText = job.destinationHub ? `${job.destinationHub.code} (${job.destinationHub.city})` : job.destination;
    let actionHtml = '';

    if (leg === 'pickup') {
      if (job.status === 'booked') {
        actionHtml = `<button class="btn btn-primary btn-sm" data-job-action="event" data-status="picked_up" data-location="${esc(job.origin)}" data-id="${esc(job._id)}" type="button">Mark Picked Up</button>`;
      } else if (job.status === 'picked_up') {
        actionHtml = `<button class="btn btn-primary btn-sm" data-job-action="event" data-status="in_transit" data-location="${esc(job.origin)}" data-id="${esc(job._id)}" type="button">Mark In Transit</button>`;
      } else if (job.status === 'in_transit') {
        actionHtml = `<button class="btn btn-secondary btn-sm" data-job-action="event" data-status="reached_hub" data-location="${esc(destHubText)}" data-id="${esc(job._id)}" type="button">Mark Reached Hub (${esc(job.destination)})</button>`;
      }
    } else {
      if (job.status === 'reached_hub' || job.status === 'at_hub') {
        actionHtml = `<button class="btn btn-primary btn-sm" data-job-action="event" data-status="picked_up_from_hub" data-location="${esc(destHubText)}" data-id="${esc(job._id)}" type="button">Picked Up from Hub</button>`;
      } else if (job.status === 'picked_up_from_hub') {
        actionHtml = `<button class="btn btn-primary btn-sm" data-job-action="event" data-status="out_for_delivery" data-location="${esc(job.destination)}" data-id="${esc(job._id)}" type="button">Mark Out for Delivery</button>`;
      } else if (job.status === 'out_for_delivery') {
        actionHtml = `
          <form class="stack-form job-proof-form" data-id="${esc(job._id)}" style="width:100%; margin-top:8px;">
            <div class="form-row">
              <label>Received By
                <input type="text" name="receivedBy" required minlength="2" maxlength="100" value="${esc(job.receiverName)}" />
              </label>
              <label>Location
                <input type="text" name="location" required minlength="2" maxlength="100" value="${esc(job.destination)}" />
              </label>
            </div>
            <label>Delivery Proof Photo (required: JPG/PNG/WebP, max 5 MB)
              <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required />
            </label>
            <div class="inline-actions" style="flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" type="submit">Upload Proof &amp; Mark Delivered</button>
              <button class="btn btn-danger btn-sm" data-job-action="event" data-status="failed" data-location="${esc(job.destination)}" data-id="${esc(job._id)}" type="button">Mark Failed</button>
            </div>
          </form>
        `;
      } else if (job.status === 'failed') {
        actionHtml = `<button class="btn btn-primary btn-sm" data-job-action="event" data-status="out_for_delivery" data-location="${esc(job.destination)}" data-id="${esc(job._id)}" type="button">Retry Out for Delivery</button>`;
      }
    }

    return `
      <article class="job-card">
        <div class="job-card-head">
          <div>
            <div class="mono" style="font-weight:700;">${esc(job.trackingNumber)}</div>
            <div class="muted small">${esc(job.origin)} &rarr; ${esc(job.destination)}</div>
          </div>
          ${statusBadge(job.status)}
        </div>
        <div class="job-meta">
          <div><strong>Receiver:</strong> ${esc(job.receiverName)} (${esc(job.receiverPhone)})</div>
          <div><strong>Address:</strong> ${esc(job.deliveryAddress)}</div>
          <div><strong>Weight:</strong> ${esc(job.weightKg)} kg &middot; <strong>Destination Hub:</strong> ${esc(destHubText)}</div>
        </div>
        <div class="job-actions">${actionHtml}</div>
      </article>
    `;
  }

  async function loadMyAgentJobs(silent = false) {
    if (!state.user || state.user.role !== 'delivery_agent') return;
    try {
      const data = await api('/agents/me/jobs');
      if (data.agent && data.agent.hub) {
        $('agentPortalSubtitle').textContent =
          `Hub: ${data.agent.hub.name} (${data.agent.hub.code}, ${data.agent.hub.city}) · Active assignments refresh automatically every 4s.`;
      }

      $('pickupCountBadge').textContent = `${data.pickupJobs.length} active`;
      $('finalCountBadge').textContent = `${data.finalDeliveryJobs.length} active`;

      $('pickupJobsList').innerHTML = data.pickupJobs.length
        ? data.pickupJobs.map((j) => buildJobCard(j, 'pickup')).join('')
        : '<p class="muted small">No active pickup jobs assigned.</p>';

      $('finalJobsList').innerHTML = data.finalDeliveryJobs.length
        ? data.finalDeliveryJobs.map((j) => buildJobCard(j, 'final_delivery')).join('')
        : '<p class="muted small">No active final-delivery jobs assigned.</p>';

      wireAgentJobHandlers();
    } catch (err) {
      if (!silent) toast(err.message, 'error');
    }
  }

  function wireAgentJobHandlers() {
    document.querySelectorAll('button[data-job-action="event"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { id, status, location } = btn.dataset;
        btn.disabled = true;
        try {
          await api(`/shipments/${id}/events`, {
            method: 'POST',
            body: JSON.stringify({ status, location })
          });
          toast(
            status === 'reached_hub'
              ? 'Reached destination hub! Pickup leg completed and released.'
              : `Updated to ${STATUS_LABELS[status] || status}.`,
            'success'
          );
          loadMyAgentJobs();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    document.querySelectorAll('form.job-proof-form').forEach((form) => {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const id = form.dataset.id;
        const photoFile = form.photo.files[0];
        if (!photoFile) {
          toast('A proof-of-delivery photo is required.', 'error');
          return;
        }
        const formData = new FormData();
        formData.append('receivedBy', form.receivedBy.value.trim());
        formData.append('location', form.location.value.trim());
        formData.append('photo', photoFile);
        const submitBtn = form.querySelector('button[type="submit"]');
        submitBtn.disabled = true;
        try {
          await api(`/shipments/${id}/proof`, { method: 'POST', body: formData });
          toast('Proof uploaded & shipment marked Delivered!', 'success');
          loadMyAgentJobs();
        } catch (err) {
          toast(err.message, 'error');
          submitBtn.disabled = false;
        }
      });
    });
  }

  /* ---------- EVENT WIRING ---------- */
  function bindEvents() {
    $('brandBtn').addEventListener('click', () => switchView('track'));
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('openLoginBtn').addEventListener('click', () => {
      switchAuthTab('login');
      openModal('authModal');
    });
    $('openRegisterBtn').addEventListener('click', () => {
      switchAuthTab('register');
      openModal('authModal');
    });
    $('tabLogin').addEventListener('click', () => switchAuthTab('login'));
    $('tabRegister').addEventListener('click', () => switchAuthTab('register'));
    $('logoutBtn').addEventListener('click', () => {
      clearSession();
      toast('Signed out.');
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });

    $('loginForm').addEventListener('submit', handleLogin);
    $('registerForm').addEventListener('submit', handleRegister);
    $('trackForm').addEventListener('submit', handleTrack);

    $('searchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state.page = 1;
      loadShipments();
    });
    $('resetFiltersBtn').addEventListener('click', () => {
      $('searchForm').reset();
      state.page = 1;
      loadShipments();
    });
    $('prevPageBtn').addEventListener('click', () => {
      if (state.page > 1) { state.page--; loadShipments(); }
    });
    $('nextPageBtn').addEventListener('click', () => {
      if (state.page < state.totalPages) { state.page++; loadShipments(); }
    });

    $('openBookModalBtn').addEventListener('click', openBookModal);
    $('shipmentForm').addEventListener('submit', handleShipmentSubmit);

    $('shipmentsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'view-shipment') openShipmentDetail(id);
      if (action === 'edit-shipment') openEditShipmentModal(id);
      if (action === 'cancel-shipment') cancelShipment(id);
    });

    $('downloadSampleCsvBtn').addEventListener('click', () => {
      const sample = [
        'receiverName,receiverPhone,origin,destination,deliveryAddress,weightKg',
        'Demo Receiver 1,9000000000,Hyderabad,Chennai,14 Anna Salai Chennai,2.5',
        'Demo Receiver 2,9000000001,Hyderabad,Bengaluru,28 Indiranagar Bengaluru,1.5'
      ].join('\n');
      const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sample-shipments.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
    $('csvFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      $('csvFileName').textContent = file ? file.name : 'Choose a .csv file';
    });
    $('importForm').addEventListener('submit', handleImportSubmit);
    $('importLookupForm').addEventListener('submit', handleImportLookup);

    $('openHubModalBtn').addEventListener('click', () => openHubModal());
    $('hubForm').addEventListener('submit', handleHubSubmit);
    $('hubsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'select-hub') {
        state.selectedHubId = id;
        loadHubs();
      }
      if (action === 'edit-hub') openHubModal(state.hubs.find((h) => h._id === id));
      if (action === 'delete-hub') deactivateHub(id);
    });
    $('hubSelectorTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-hub-id]');
      if (!btn) return;
      state.selectedHubId = btn.dataset.hubId;
      document.querySelectorAll('.hub-pill').forEach((p) => {
        p.classList.toggle('active', p.dataset.hubId === state.selectedHubId);
      });
      loadHubOverview(state.selectedHubId);
    });

    $('openAgentModalBtn').addEventListener('click', () => {
      if (!state.hubs.length) {
        toast('Create an active hub first before adding agents.', 'error');
        return;
      }
      openAgentModal();
    });
    $('agentForm').addEventListener('submit', handleAgentSubmit);
    $('agentsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'edit-agent') {
        openAgentModal(state.agents.find((a) => a._id === btn.dataset.id));
      }
    });
  }

  bindEvents();
  checkHealth();
  bootstrapAuth();
})();
