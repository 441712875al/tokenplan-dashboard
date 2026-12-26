/* Token Plan dashboard client. */
(function () {
  'use strict';

  var AUTO_REFRESH_MS = 60 * 1000;
  var DETAIL_PAGE_STEP = 18;
  var DETAIL_INITIAL_ROWS = 12;

  var state = {
    data: null,
    range: 7,
    tableView: { token: false, credit: false, today: false },
    detailVisible: DETAIL_INITIAL_ROWS,
    loading: false,
    lastAttemptAt: 0,
    needsLogin: false,
    loginStarting: false,
    loginPollTimer: null,
    loginMode: 'login', // 'login' | 'relogin'
    toastTimer: null,
    bannerAction: null,
    refreshing: false
  };

  function $(id) { return document.getElementById(id); }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  /* ------------------------------ formatting ----------------------------- */

  function trimNum(s) {
    return String(s).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  }

  function fmtInt(n, frac) {
    var v = Number(n) || 0;
    var f = frac === undefined ? 0 : frac;
    return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: f });
  }

  function fmtCredits(n) {
    var v = Number(n) || 0;
    return v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function fmtQuota(n) {
    var v = Number(n) || 0;
    if (v === 0) return '0';
    if (v > 0 && v < 0.0001) return '<0.0001';
    return v.toFixed(4);
  }

  function fmtPercent(n) {
    return (Number(n) || 0).toFixed(1) + '%';
  }

  function tokenParts(n) {
    var v = Number(n) || 0;
    if (v >= 1e8) {
      return { num: (v / 1e8).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), unit: '亿' };
    }
    if (v >= 1e4) {
      return { num: (v / 1e4).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }), unit: '万' };
    }
    return { num: fmtInt(v), unit: '' };
  }

  function fmtTokens(n) {
    var p = tokenParts(n);
    return p.num + p.unit;
  }

  function fmtAxisTokens(v) {
    if (v >= 1e8) return trimNum((v / 1e8).toFixed(2)) + '亿';
    if (v >= 1e4) return trimNum((v / 1e4).toFixed(v >= 1e6 ? 0 : 1)) + '万';
    return fmtInt(v);
  }

  function fmtAxisCredits(v) {
    if (v >= 1e4) return trimNum((v / 1e4).toFixed(1)) + '万';
    if (v >= 10) return fmtInt(v);
    return trimNum(v.toFixed(1));
  }

  function bjIso(ms) {
    return new Date(ms + 8 * 3600 * 1000).toISOString();
  }

  function fmtUpdated(ms) {
    var iso = bjIso(ms);
    return '更新于 ' + iso.slice(11, 19);
  }

  function fmtTimeHM(tsSec) {
    return new Date((tsSec + 8 * 3600) * 1000).toISOString().slice(11, 16);
  }

  function fmtDateTimeShort(str) {
    if (!str) return '—';
    return String(str).slice(0, 16);
  }

  function fmtDateShort(str) {
    if (!str) return '—';
    return String(str).slice(5, 10);
  }

  function setStatValue(el, n) {
    var p = tokenParts(n);
    clear(el);
    el.appendChild(document.createTextNode(p.num));
    if (p.unit) {
      var unit = document.createElement('span');
      unit.className = 'stat-unit';
      unit.textContent = p.unit;
      el.appendChild(unit);
    }
  }

  function setStatValueText(el, num, unit) {
    clear(el);
    el.appendChild(document.createTextNode(num));
    if (unit) {
      var u = document.createElement('span');
      u.className = 'stat-unit';
      u.textContent = unit;
      el.appendChild(u);
    }
  }

  function setPill(el, tone, icon, text, extraClass) {
    el.className = 'pill' + (extraClass ? ' ' + extraClass : '') + (tone ? ' ' + tone : '');
    clear(el);
    if (icon) {
      var ic = document.createElement('span');
      ic.className = 'pill-icon';
      ic.setAttribute('aria-hidden', 'true');
      ic.textContent = icon;
      el.appendChild(ic);
    }
    el.appendChild(document.createTextNode(text));
  }

  /* ------------------------------ view switching ------------------------- */

  function showView(name) {
    $('loadingView').hidden = name !== 'loading';
    $('loginView').hidden = name !== 'login';
    $('errorView').hidden = name !== 'error';
    $('app').hidden = name !== 'app';
    if (name !== 'app') $('toast').hidden = true;
  }

  function showLoginView(reason) {
    state.needsLogin = true;
    showView('login');
    var expired = reason === 'expired';
    var changed = reason === 'relogin';
    $('loginTitle').textContent = expired ? '登录状态已过期' : '登录腾讯云，查看 Token Plan';
    $('loginDesc').textContent = expired
      ? '腾讯云的登录会话已失效，需要重新登录后才能继续刷新用量数据。'
      : '点击下方按钮，会在新的 Chrome 窗口中打开腾讯云控制台。完成登录后，本机服务会保存会话并自动拉取用量数据。';
    $('loginBtn').textContent = expired ? '重新登录' : '打开登录窗口';
    $('loginBtn').disabled = false;
    setLoginStatus('', false);
    return changed;
  }

  function setLoginStatus(text, isError, withSpinner) {
    var el = $('loginStatus');
    clear(el);
    el.className = 'login-status' + (isError ? ' is-error' : '');
    if (withSpinner) {
      var wrap = document.createElement('span');
      wrap.className = 'status-row';
      var sp = document.createElement('span');
      sp.className = 'spinner';
      sp.setAttribute('aria-hidden', 'true');
      wrap.appendChild(sp);
      wrap.appendChild(document.createTextNode(text));
      el.appendChild(wrap);
    } else {
      el.textContent = text || '';
    }
  }

  function showErrorView(message) {
    showView('error');
    $('errorMessage').textContent = message || '数据加载失败，请稍后重试。';
  }

  function showBanner(text, tone, btnLabel, action) {
    var b = $('banner');
    clear(b);
    b.className = 'banner' + (tone === 'warning' ? ' is-warning' : '');
    var main = document.createElement('div');
    main.className = 'banner-main';
    var icon = document.createElement('span');
    icon.className = 'banner-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '!';
    var span = document.createElement('span');
    span.textContent = text;
    main.appendChild(icon);
    main.appendChild(span);
    b.appendChild(main);
    if (btnLabel) {
      var btn = document.createElement('button');
      btn.className = 'banner-btn';
      btn.type = 'button';
      btn.textContent = btnLabel;
      state.bannerAction = action || null;
      btn.addEventListener('click', function () {
        if (typeof state.bannerAction === 'function') state.bannerAction();
      });
      b.appendChild(btn);
    }
    b.hidden = false;
  }

  function hideBanner() {
    $('banner').hidden = true;
    state.bannerAction = null;
  }

  function showToast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { t.hidden = true; }, ms || 2800);
  }

  function setRefreshing(on) {
    state.refreshing = !!on;
    var content = $('dashboardContent');
    if (content) content.classList.toggle('is-refreshing', !!on && !!state.data);
    var btn = $('refreshBtn');
    if (btn) btn.classList.toggle('is-spinning', !!on);
    var root = $('app');
    if (root) root.setAttribute('aria-busy', on ? 'true' : 'false');
  }

  /* ------------------------------ status helpers ------------------------- */

  function packageStatusMeta(status) {
    switch (status) {
      case 'ACTIVE': return { label: '生效中', tone: 'good', icon: '✓' };
      case 'EXPIRED': return { label: '已过期', tone: 'critical', icon: '!' };
      case 'DESTROYED': return { label: '已失效', tone: 'critical', icon: '!' };
      case 'UNPURCHASED': return { label: '未购买', tone: '', icon: '' };
      default: return { label: status || '未知', tone: '', icon: '' };
    }
  }

  function quotaStatusMeta(pkg) {
    if (pkg.cycle.expired) return { label: '周期已结束', tone: 'critical', icon: '!' };
    if (pkg.remainingCredits <= 0) return { label: '积分已用完', tone: 'critical', icon: '!' };
    if (pkg.usedPercent >= 90) return { label: '即将耗尽', tone: 'critical', icon: '!' };
    if (pkg.usedPercent >= 75) return { label: '接近上限', tone: 'warning', icon: '!' };
    return { label: '余量充足', tone: 'good', icon: '✓' };
  }

  function projectionMeta(p, pkg) {
    var days = pkg.cycle.remainingDays;
    if (pkg.remainingCredits <= 0) {
      return { tone: 'critical', icon: '!', text: '本周期积分已用完' };
    }
    if (p.status === 'good') {
      return { tone: 'good', icon: '✓', text: '可覆盖剩余 ' + days + ' 天' };
    }
    if (p.status === 'warning' || p.status === 'critical') {
      var shortDays = p.projectedDays !== null ? Math.max(0, days - p.projectedDays) : null;
      var text = shortDays !== null ? '预计提前 ' + shortDays.toFixed(1) + ' 天用完' : '额度可能提前用完';
      return { tone: p.status === 'warning' ? 'warning' : 'critical', icon: '!', text: text };
    }
    if (pkg.cycle.expired) return { tone: 'unknown', icon: '–', text: '套餐周期已结束' };
    return { tone: 'unknown', icon: '–', text: '近 ' + p.windowDays + ' 日无消耗，暂无法估算' };
  }

  function autoRenewChip(on) {
    var el = $('autoRenewChip');
    clear(el);
    el.className = 'chip' + (on ? ' good' : '');
    var dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.setAttribute('aria-hidden', 'true');
    el.appendChild(dot);
    el.appendChild(document.createTextNode(on ? '自动续费已开启' : '自动续费未开启'));
  }

  /* ------------------------------ render core ---------------------------- */

  function currentDays() {
    if (!state.data) return [];
    return state.range === 30 ? state.data.daily.days30 : state.data.daily.days7;
  }

  function renderDashboard(data) {
    state.data = data;
    var pkg = data.package;
    var cycle = pkg.cycle;

    // Header
    $('planName').textContent = pkg.name || 'Token Plan';
    $('planTier').textContent = pkg.plan || '个人版';
    $('planRegion').textContent = pkg.region || '—';
    var pkgMeta = packageStatusMeta(pkg.status);
    setPill($('planStatusPill'), pkgMeta.tone, pkgMeta.icon, pkgMeta.label);
    $('planStatusPill').classList.add('status-pill');
    $('updatedText').textContent = fmtUpdated(data.fetchedAt || Date.now());

    // Hero: credits usage
    var usedPct = clamp(pkg.usedPercent, 0, 100);
    $('heroRange').textContent = fmtDateTimeShort(pkg.startTime).slice(0, 10) + ' 至 ' + fmtDateTimeShort(pkg.expireTime).slice(0, 10);
    $('usedPercent').textContent = usedPct.toFixed(1);
    $('usedCredits').textContent = fmtCredits(pkg.usedCredits);
    $('totalCredits').textContent = fmtInt(pkg.totalCredits);
    $('remainingCredits').textContent = fmtCredits(pkg.remainingCredits);
    var remainingPct = pkg.totalCredits > 0
      ? clamp(pkg.remainingCredits / pkg.totalCredits * 100, 0, 100)
      : clamp(100 - pkg.usedPercent, 0, 100);
    $('remainingPercent').textContent = fmtPercent(remainingPct);
    $('meterMax').textContent = fmtInt(pkg.totalCredits) + ' 积分';
    var meter = $('usageMeter');
    meter.classList.remove('is-warning', 'is-critical');
    if (pkg.remainingCredits <= 0 || pkg.usedPercent >= 90) meter.classList.add('is-critical');
    else if (pkg.usedPercent >= 75) meter.classList.add('is-warning');
    meter.setAttribute('aria-valuenow', String(Math.round(pkg.usedPercent * 10) / 10));
    meter.setAttribute('aria-valuetext', '已用 ' + fmtPercent(pkg.usedPercent) + '，剩余 ' + fmtCredits(pkg.remainingCredits) + ' 积分');
    $('usageMeterFill').style.width = usedPct + '%';
    var quotaMeta = quotaStatusMeta(pkg);
    setPill($('quotaStatusPill'), quotaMeta.tone, quotaMeta.icon, quotaMeta.label);
    $('dailyBudget').textContent = data.projection.dailyBudget === null
      ? '—' : fmtCredits(data.projection.dailyBudget) + ' 积分/天';
    $('cycleElapsed').textContent = cycle.expired ? '周期已结束' : '已过 ' + fmtPercent(cycle.elapsedPercent);

    // Days remaining card
    setPill($('daysStatusPill'), pkgMeta.tone, pkgMeta.icon, pkgMeta.label, 'status-pill');
    $('remainingDays').textContent = String(cycle.remainingDays);
    $('expireDate').textContent = fmtDateTimeShort(pkg.expireTime);
    var elapsedPct = cycle.expired ? 100 : clamp(cycle.elapsedPercent, 0, 100);
    $('cycleFill').style.width = elapsedPct + '%';
    $('cycleMarker').style.left = elapsedPct + '%';
    $('cycleStartLabel').textContent = '开始 ' + fmtDateShort(pkg.startTime);
    $('cycleEndLabel').textContent = '结束 ' + fmtDateShort(pkg.expireTime);
    $('cycleElapsedLabel').textContent = cycle.expired ? '已结束' : '已过 ' + cycle.elapsedDays.toFixed(1) + ' 天';
    autoRenewChip(pkg.autoRenew);
    $('planChip').textContent = pkg.plan ? pkg.plan + ' 套餐' : pkg.name;
    $('regionChip').textContent = pkg.region || '区域 —';

    // Stat tiles
    setStatValue($('totalTokenValue'), pkg.totalToken);
    $('totalTokenSub').textContent = '输入 ' + fmtTokens(pkg.inputTotalToken) + ' · 输出 ' + fmtTokens(pkg.outputToken);
    setStatValue($('cacheTokenValue'), pkg.cachedInputToken);
    $('cacheTokenSub').textContent = '占输入 ' + fmtPercent(pkg.cacheHitRate);
    setStatValue($('todayTokenValue'), data.today.tokens);
    var lastTime = data.today.series.length ? data.today.series[data.today.series.length - 1].time : '';
    $('todayTokenSub').textContent = '今日积分 ' + fmtCredits(data.today.credits) + (lastTime ? ' · 更新至 ' + lastTime : '');

    var proj = data.projection;
    if (proj.projectedDays === null) {
      setStatValueText($('projectedDaysValue'), '—', '');
    } else {
      var pd = proj.projectedDays;
      setStatValueText($('projectedDaysValue'), pd >= 1000 ? '999+' : pd.toFixed(1), '天');
    }
    $('projectedDaysSub').textContent = proj.avgDailyCredits7 > 0
      ? '近 ' + proj.windowDays + ' 日日均 ' + fmtCredits(proj.avgDailyCredits7) + ' 积分/天'
      : '近 ' + proj.windowDays + ' 日暂无积分消耗';
    var pm = projectionMeta(proj, pkg);
    var ps = $('projectionStatus');
    clear(ps);
    ps.className = 'stat-status ' + pm.tone;
    var pIcon = document.createElement('span');
    pIcon.className = 'status-icon';
    pIcon.setAttribute('aria-hidden', 'true');
    pIcon.textContent = pm.icon;
    ps.appendChild(pIcon);
    ps.appendChild(document.createTextNode(pm.text));

    // Footer notes
    var authLabel = data.authMode === 'aksk' ? 'AK/SK 持久密钥' : '控制台登录态';
    if (data.fallbackFrom) {
      authLabel += data.fallbackFrom === 'aksk' ? '（AK/SK 不可用，已回退）' : '（已回退）';
    }
    $('footAuth').textContent = '凭证：' + authLabel;
    $('footAdjust').textContent = data.tokenAdjustment > 0 ? 'Token 总量已合并今日实时调用明细' : '';

    // Section subtitle + chart subs
    $('trendSub').textContent = '近 ' + state.range + ' 天 · 今日 ' + fmtTokens(data.today.tokens) + ' Token（实时）';

    syncRangeButtons();
    renderDaily();
    renderTodayLive();
    renderModels();
    renderDetail();

    // Non-fatal warnings
    if (data.warnings && data.warnings.length) {
      showBanner('部分数据拉取失败：' + data.warnings[0], 'warning', '重试', function () { loadOverview(true, { manual: true }); });
    }
  }

  function syncRangeButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (btn) {
      var active = Number(btn.getAttribute('data-range')) === state.range;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  /* ------------------------------ daily charts --------------------------- */

  function buildMiniTable(container, columns, rows) {
    clear(container);
    var table = document.createElement('table');
    table.className = 'mini-table';
    var thead = document.createElement('thead');
    var trh = document.createElement('tr');
    columns.forEach(function (c) {
      var th = document.createElement('th');
      th.scope = 'col';
      if (c.num) th.className = 'num';
      th.textContent = c.label;
      trh.appendChild(th);
    });
    thead.appendChild(trh);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      row.forEach(function (cell, idx) {
        var td = document.createElement('td');
        if (columns[idx].num) td.className = 'num';
        td.textContent = cell;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function renderDaily() {
    var data = state.data;
    if (!data) return;
    var days = currentDays();

    var tokenSum = 0, creditSum = 0, maxToken = 0, maxCredit = 0;
    days.forEach(function (d) {
      tokenSum += d.tokens; creditSum += d.credits;
      if (d.tokens > maxToken) maxToken = d.tokens;
      if (d.credits > maxCredit) maxCredit = d.credits;
    });

    $('tokenChartSub').textContent = '单位：Token · 区间合计 ' + fmtTokens(tokenSum);
    var budget = data.projection.dailyBudget;
    $('creditChartSub').textContent = '单位：积分 · 区间合计 ' + fmtCredits(creditSum) +
      (budget !== null && budget > 0 ? ' · 虚线为日均预算 ' + fmtCredits(budget) + ' 积分/天' : '');

    // Tables (twins of the charts)
    var tableRows = days.map(function (d) {
      var dateLabel = d.date + (d.isToday ? '（今日）' : '');
      return [dateLabel, fmtInt(d.tokens), fmtInt(d.credits, 2)];
    });
    buildMiniTable($('tokenTable'), [
      { label: '日期' }, { label: 'Token', num: true }, { label: '积分', num: true }
    ], tableRows);
    buildMiniTable($('creditTable'), [
      { label: '日期' }, { label: '积分', num: true }, { label: 'Token', num: true }
    ], days.map(function (d) {
      var dateLabel = d.date + (d.isToday ? '（今日）' : '');
      return [dateLabel, fmtInt(d.credits, 2), fmtInt(d.tokens)];
    }));

    var tokenItems = days.map(function (d) {
      return {
        label: d.label,
        shortLabel: d.isToday ? '今日' : d.label,
        fullLabel: d.date + (d.isToday ? '（今日）' : ''),
        value: d.tokens,
        isToday: d.isToday,
        credits: d.credits
      };
    });
    var creditItems = days.map(function (d) {
      return {
        label: d.label,
        shortLabel: d.isToday ? '今日' : d.label,
        fullLabel: d.date + (d.isToday ? '（今日）' : ''),
        value: d.credits,
        isToday: d.isToday,
        tokens: d.tokens
      };
    });

    state._tokenChartOpts = {
      data: tokenItems,
      seriesRole: 'token',
      height: 278,
      formatValue: function (v) { return fmtTokens(v) + ' Token'; },
      formatDirect: function (v) { return fmtTokens(v); },
      formatAxis: fmtAxisTokens,
      extraText: function (item) { return '积分 ' + fmtCredits(item.credits); },
      ariaLabel: '每日 Token 用量，近 ' + state.range + ' 天，合计 ' + fmtTokens(tokenSum) + ' Token',
      emptyText: '该区间暂无 Token 用量'
    };
    state._creditChartOpts = {
      data: creditItems,
      seriesRole: 'credit',
      height: 278,
      formatValue: function (v) { return fmtCredits(v) + ' 积分'; },
      formatDirect: function (v) { return fmtCredits(v); },
      formatAxis: fmtAxisCredits,
      extraText: function (item) { return 'Token ' + fmtTokens(item.tokens); },
      refLine: budget !== null && budget > 0 ? { value: budget, label: '日均预算 ' + fmtCredits(budget) } : null,
      ariaLabel: '每日积分用量，近 ' + state.range + ' 天，合计 ' + fmtCredits(creditSum) + ' 积分',
      emptyText: '该区间暂无积分用量'
    };

    applyTableView('token');
    applyTableView('credit');
  }

  /* ------------------------------ today live ----------------------------- */

  function renderTodayLive() {
    var data = state.data;
    if (!data) return;
    var series = data.today.series || [];
    var lastTime = series.length ? series[series.length - 1].time : '';
    $('todayChartSub').textContent = series.length
      ? '每 5 分钟 Token 消耗 · 共 ' + series.length + ' 个时间点' + (lastTime ? ' · 最新 ' + lastTime : '')
      : '每 5 分钟 Token 消耗';

    buildMiniTable($('todayTable'), [
      { label: '时间' }, { label: 'Token', num: true }, { label: '积分', num: true }
    ], series.map(function (p) {
      return [data.today.date + ' ' + p.time, fmtInt(p.tokens), fmtInt(p.credits, 2)];
    }));

    state._todayChartOpts = {
      data: series.map(function (p) {
        return {
          t: p.t,
          value: p.tokens,
          label: p.time,
          fullLabel: data.today.date + ' ' + p.time,
          credits: p.credits
        };
      }),
      seriesRole: 'token',
      height: 278,
      formatValue: function (v) { return fmtTokens(v) + ' Token'; },
      formatDirect: function (v) { return fmtTokens(v); },
      formatAxis: fmtAxisTokens,
      formatTime: function (t) { return fmtTimeHM(Math.round(t)); },
      extraText: function (item) { return '积分 ' + fmtCredits(item.credits); },
      ariaLabel: '今日实时 Token 用量，每 5 分钟，共 ' + series.length + ' 个时间点，合计 ' + fmtTokens(data.today.tokens) + ' Token',
      emptyText: '今日暂无 Token 消耗'
    };

    applyTableView('today');
  }

  /* ------------------------------ models --------------------------------- */

  function renderModels() {
    var data = state.data;
    var list = $('modelList');
    clear(list);
    var models = data.modelUsage || [];
    var meta = data.modelUsageMeta || {};
    if (!models.length) {
      $('modelSub').textContent = '今日暂无调用明细';
      var empty = document.createElement('div');
      empty.className = 'model-empty';
      empty.textContent = '今日暂无模型用量数据';
      list.appendChild(empty);
      return;
    }
    var rows = meta.rows || 0;
    $('modelSub').textContent = meta.complete
      ? '基于今日全部 ' + rows + ' 条调用'
      : '基于今日最近 ' + rows + ' 条调用';
    var maxTokens = models[0].tokens || 1;
    models.forEach(function (m) {
      var item = document.createElement('div');
      item.className = 'model-item';

      var top = document.createElement('div');
      top.className = 'model-top';
      var name = document.createElement('span');
      name.className = 'model-name';
      name.textContent = m.model;
      name.title = m.model;
      var value = document.createElement('span');
      value.className = 'model-value';
      value.textContent = fmtTokens(m.tokens);
      top.appendChild(name);
      top.appendChild(value);

      var track = document.createElement('div');
      track.className = 'model-track';
      track.setAttribute('role', 'img');
      track.setAttribute('aria-label', m.model + '：' + fmtTokens(m.tokens) + ' Token，占已拉取调用的 ' + fmtPercent(m.share));
      var fill = document.createElement('div');
      fill.className = 'model-fill';
      fill.style.width = clamp(m.tokens / maxTokens * 100, 0, 100) + '%';
      if (m.isOther) fill.style.opacity = '0.55';
      track.appendChild(fill);

      var metaEl = document.createElement('div');
      metaEl.className = 'model-meta';
      metaEl.textContent = '占比 ' + fmtPercent(m.share) + ' · ' + m.requests + ' 次调用 · ' + fmtCredits(m.credits) + ' 积分';

      item.appendChild(top);
      item.appendChild(track);
      item.appendChild(metaEl);
      list.appendChild(item);
    });

    var totalEl = document.createElement('div');
    totalEl.className = 'model-total';
    var left = document.createElement('span');
    left.textContent = '已拉取调用合计';
    var right = document.createElement('span');
    right.textContent = fmtTokens(meta.tokens) + ' Token · ' + fmtCredits(meta.credits) + ' 积分';
    totalEl.appendChild(left);
    totalEl.appendChild(right);
    list.appendChild(totalEl);
  }

  /* ------------------------------ detail table --------------------------- */

  function renderDetail() {
    var data = state.data;
    if (!data) return;
    var rows = data.recentRequests || [];
    var total = data.detail.fetched || rows.length;
    var visible = Math.min(state.detailVisible, rows.length);
    var tbody = $('detailBody');
    clear(tbody);
    $('detailEmpty').hidden = rows.length > 0;
    $('detailTable').hidden = rows.length === 0;

    var frag = document.createDocumentFragment();
    rows.slice(0, visible).forEach(function (r) {
      var tr = document.createElement('tr');
      var tdTime = document.createElement('td');
      tdTime.className = 'time-cell';
      tdTime.textContent = r.time;
      tdTime.title = r.dateTime;
      tr.appendChild(tdTime);

      var tdModel = document.createElement('td');
      tdModel.className = 'model-cell';
      tdModel.textContent = r.model;
      tdModel.title = r.model;
      tr.appendChild(tdModel);

      function numCell(v) {
        var td = document.createElement('td');
        td.className = 'num';
        td.textContent = fmtInt(v);
        return td;
      }
      tr.appendChild(numCell(r.inputToken));
      tr.appendChild(numCell(r.outputToken));
      var tdCache = numCell(r.cacheToken);
      tdCache.className = 'num muted-cell';
      tr.appendChild(tdCache);
      tr.appendChild(numCell(r.totalToken));
      var tdCredit = document.createElement('td');
      tdCredit.className = 'num credit-cell';
      tdCredit.textContent = fmtQuota(r.credits);
      tr.appendChild(tdCredit);

      frag.appendChild(tr);
    });
    tbody.appendChild(frag);

    var sub = '今日共 ' + total + ' 条调用' + (data.detail.complete ? '' : '（已拉取最近 ' + total + ' 条）');
    if (rows.length < total) sub += ' · 明细表显示最近 ' + rows.length + ' 条';
    $('detailSub').textContent = sub;

    var more = $('moreRowsBtn');
    if (visible < rows.length) {
      more.hidden = false;
      more.textContent = '显示更多（剩余 ' + (rows.length - visible) + ' 条）';
    } else {
      more.hidden = true;
    }
  }

  /* ------------------------------ chart view toggles --------------------- */

  function applyTableView(target) {
    var isTable = !!state.tableView[target];
    var tableId = target === 'token' ? 'tokenTable' : target === 'credit' ? 'creditTable' : 'todayTable';
    var hostId = target === 'token' ? 'tokenChart' : target === 'credit' ? 'creditChart' : 'todayChart';
    var host = $(hostId);
    var table = $(tableId);
    var wrap = host.closest('.chart-wrap');
    var btn = document.querySelector('.table-toggle[data-target="' + target + '"]');
    wrap.hidden = isTable;
    table.hidden = !isTable;
    if (btn) {
      btn.setAttribute('aria-expanded', isTable ? 'true' : 'false');
      btn.textContent = isTable ? '图表' : '表格';
    }
    if (!isTable) renderOneChart(target);
  }

  function renderOneChart(target) {
    if (!window.TPDCharts) return;
    if (target === 'token' && state._tokenChartOpts) {
      window.TPDCharts.barChart($('tokenChart'), state._tokenChartOpts);
    } else if (target === 'credit' && state._creditChartOpts) {
      window.TPDCharts.barChart($('creditChart'), state._creditChartOpts);
    } else if (target === 'today' && state._todayChartOpts) {
      window.TPDCharts.areaChart($('todayChart'), state._todayChartOpts);
    }
  }

  function renderVisibleCharts() {
    ['token', 'credit', 'today'].forEach(function (t) {
      if (!state.tableView[t]) renderOneChart(t);
    });
  }

  /* ------------------------------ data loading --------------------------- */

  function setAuthButtonsDisabled(disabled) {
    $('loginBtn').disabled = !!disabled;
    $('reloginBtn').disabled = !!disabled;
  }

  function loadOverview(force, opts) {
    opts = opts || {};
    if (state.loading) return Promise.resolve();
    state.loading = true;
    state.lastAttemptAt = Date.now();
    var hadData = !!state.data;

    if (!hadData) showView('loading');
    else setRefreshing(true);

    var url = '/api/overview' + (force ? '?force=1' : '');
    return fetch(url, { cache: 'no-store', credentials: 'same-origin' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok || !json.ok) {
          var err = (json && json.error) || { code: 'HTTP_' + res.status, message: '请求失败（HTTP ' + res.status + '）' };
          return handleLoadError(err, hadData);
        }
        state.needsLogin = false;
        state.lastError = null;
        hideBanner();
        if (opts.manual) {
          state.detailVisible = DETAIL_INITIAL_ROWS;
        }
        showView('app');
        renderDashboard(json.data);
        if (opts.toast) showToast(opts.toast);
      });
    }).catch(function () {
      return handleLoadError({ code: 'NETWORK', message: '无法连接本机服务，请确认看板服务仍在运行' }, hadData);
    }).then(function () {
      state.loading = false;
      setRefreshing(false);
    });
  }

  function handleLoadError(err, hadData) {
    var code = err.code || '';
    var message = err.message || '加载失败';
    if (code === 'NO_AUTH' || code === 'AUTH_EXPIRED') {
      stopLoginPolling();
      state.needsLogin = true;
      state.data = null;
      showLoginView(code === 'AUTH_EXPIRED' ? 'expired' : 'auth');
      return;
    }
    if (code === 'NO_PACKAGE') {
      state.needsLogin = false;
      showErrorView(message);
      return;
    }
    if (hadData) {
      state.lastError = err;
      showBanner('刷新失败：' + message, 'error', '重试', function () { loadOverview(true, { manual: true }); });
      return;
    }
    state.needsLogin = false;
    showErrorView(message);
  }

  function manualRefresh() {
    if (state.needsLogin) {
      startLogin('login');
      return;
    }
    loadOverview(true, { manual: true, toast: '已刷新' });
  }

  /* ------------------------------ login flow ----------------------------- */

  function stopLoginPolling() {
    if (state.loginPollTimer) {
      clearInterval(state.loginPollTimer);
      state.loginPollTimer = null;
    }
  }

  function startLogin(mode) {
    if (state.loginStarting) return;
    state.loginStarting = true;
    state.loginMode = mode;
    setAuthButtonsDisabled(true);

    if (mode === 'login') {
      setLoginStatus('正在打开登录窗口…', false, true);
    } else {
      showToast('正在打开登录窗口，请在浏览器中完成登录…', 3600);
    }

    fetch('/api/login/start', { method: 'POST', credentials: 'same-origin' }).then(function (res) {
      return res.json().catch(function () { return {}; });
    }).then(function () {
      pollLoginStatus();
    }).catch(function () {
      state.loginStarting = false;
      setAuthButtonsDisabled(false);
      if (mode === 'login') setLoginStatus('无法连接本机服务，请确认看板服务仍在运行', true);
      else showToast('无法打开登录窗口：本机服务不可用', 3200);
    });
  }

  function pollLoginStatus() {
    stopLoginPolling();
    var startedAt = Date.now();
    state.loginPollTimer = setInterval(function () {
      fetch('/api/login/status', { cache: 'no-store', credentials: 'same-origin' }).then(function (res) {
        return res.json();
      }).then(function (json) {
        var login = (json && json.login) || { state: 'idle' };
        if (login.state === 'pending') {
          if (state.loginMode === 'login' && !state.loginStarting) {
            setLoginStatus('请在弹出的 Chrome 窗口中完成登录…', false, true);
          } else {
            state.loginStarting = false;
            if (state.loginMode === 'login') setLoginStatus('请在弹出的 Chrome 窗口中完成登录…', false, true);
          }
          return;
        }
        stopLoginPolling();
        state.loginStarting = false;
        setAuthButtonsDisabled(false);
        if (login.state === 'success') {
          if (state.loginMode === 'login') {
            setLoginStatus('登录成功，正在加载数据…', false, true);
            state.needsLogin = false;
            setTimeout(function () { loadOverview(true, { manual: true }); }, 250);
          } else {
            state.needsLogin = false;
            showToast('登录成功，正在刷新数据…');
            loadOverview(true, { manual: true });
          }
        } else if (login.state === 'error') {
          var msg = login.message || '登录失败，请重试';
          if (state.loginMode === 'login') setLoginStatus(msg, true);
          else showToast(msg, 3600);
        } else if (Date.now() - startedAt > 20000) {
          // No login process picked up the request; stop waiting.
          if (state.loginMode === 'login') setLoginStatus('未能检测到登录窗口，请重试', true);
          else showToast('未能检测到登录窗口，请重试', 3200);
        }
      }).catch(function () {
        stopLoginPolling();
        state.loginStarting = false;
        setAuthButtonsDisabled(false);
        if (state.loginMode === 'login') setLoginStatus('无法获取登录状态，请确认看板服务仍在运行', true);
      });
    }, 1500);
  }

  /* ------------------------------ events --------------------------------- */

  function bindEvents() {
    $('refreshBtn').addEventListener('click', manualRefresh);
    $('banner').addEventListener('click', function (ev) {
      if (ev.target && ev.target.id === 'bannerBtn') return; // handled by its own listener
    });
    $('errorRetryBtn').addEventListener('click', function () {
      state.needsLogin = false;
      state.data = null;
      showView('loading');
      loadOverview(true, { manual: true });
    });
    $('loginBtn').addEventListener('click', function () { startLogin('login'); });
    $('reloginBtn').addEventListener('click', function () {
      if (state.loginStarting) return;
      startLogin('relogin');
    });

    $('themeBtn').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('tp-theme', next); } catch (e) { /* ignore */ }
    });

    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (btn) {
      btn.addEventListener('click', function () {
        var range = Number(btn.getAttribute('data-range'));
        if (range !== 7 && range !== 30) return;
        if (state.range === range) return;
        state.range = range;
        syncRangeButtons();
        if (!state.data) return;
        $('trendSub').textContent = '近 ' + state.range + ' 天 · 今日 ' + fmtTokens(state.data.today.tokens) + ' Token（实时）';
        renderDaily();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.table-toggle'), function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-target');
        if (!target) return;
        state.tableView[target] = !state.tableView[target];
        applyTableView(target);
      });
    });

    $('moreRowsBtn').addEventListener('click', function () {
      state.detailVisible += DETAIL_PAGE_STEP;
      if (state.data) renderDetail();
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.data) renderVisibleCharts();
      }, 150);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (state.needsLogin || state.loading) return;
      if (Date.now() - state.lastAttemptAt >= AUTO_REFRESH_MS) {
        loadOverview(false);
      }
    });

    setInterval(function () {
      if (document.hidden || state.loading || state.needsLogin) return;
      loadOverview(false);
    }, AUTO_REFRESH_MS);
  }

  function init() {
    bindEvents();
    loadOverview(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
