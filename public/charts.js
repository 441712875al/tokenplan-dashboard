/* Token Plan dashboard charts: dependency-free SVG renderers with hover/keyboard tooltips. */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  function svgEl(tag, attrs, text) {
    var el = document.createElementNS(NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] !== null && attrs[k] !== undefined) el.setAttribute(k, String(attrs[k]));
      });
    }
    if (text !== null && text !== undefined) el.textContent = String(text);
    return el;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    var exp = Math.floor(Math.log(raw) / Math.LN10);
    var base = Math.pow(10, exp);
    var f = raw / base;
    var nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return nf * base;
  }

  function niceScale(peak, tickCount) {
    var count = tickCount || 4;
    var step = niceStep(peak * 1.12 / count);
    var max = step * count;
    var ticks = [];
    for (var i = 0; i <= count; i++) ticks.push(step * i);
    return { max: max, ticks: ticks, step: step };
  }

  function roundedTopBar(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h));
    return 'M' + x + ',' + (y + h) +
      ' L' + x + ',' + (y + r) +
      ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
      ' L' + (x + w - r) + ',' + y +
      ' Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) +
      ' L' + (x + w) + ',' + (y + h) + ' Z';
  }

  function getTooltip(host) {
    var wrap = host.closest('.chart-wrap');
    return wrap ? wrap.querySelector('.chart-tooltip') : null;
  }

  function showEmpty(host, text, height) {
    clear(host);
    host.style.height = height + 'px';
    var div = document.createElement('div');
    div.className = 'chart-empty';
    div.textContent = text || '暂无可展示的数据';
    host.appendChild(div);
  }

  function setTooltipContent(tooltip, opts, item) {
    clear(tooltip);
    var value = document.createElement('div');
    value.className = 'tt-value';
    value.textContent = opts.formatValue(item.value);
    tooltip.appendChild(value);
    var label = document.createElement('div');
    label.className = 'tt-label';
    label.textContent = item.fullLabel || item.label || '';
    tooltip.appendChild(label);
    var extra = typeof opts.extraText === 'function' ? opts.extraText(item) : '';
    if (extra) {
      var ex = document.createElement('div');
      ex.className = 'tt-extra';
      ex.textContent = extra;
      tooltip.appendChild(ex);
    }
  }

  function positionTooltip(tooltip, hostWidth, hostHeight, x, y) {
    var tw = tooltip.offsetWidth;
    var th = tooltip.offsetHeight;
    var tx = Math.max(tw / 2 + 4, Math.min(hostWidth - tw / 2 - 4, x));
    var below = false;
    var ty = y - 10;
    if (ty - th < 2) {
      ty = y + 12;
      below = true;
    }
    if (ty + th > hostHeight - 2) ty = Math.max(2, hostHeight - th - 2);
    tooltip.style.left = tx + 'px';
    tooltip.style.top = ty + 'px';
    tooltip.style.transform = below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)';
    tooltip.hidden = false;
  }

  /* ------------------------------ bar chart ------------------------------ */

  function barChart(host, opts) {
    var data = (opts.data || []).filter(function (d) { return d && isFinite(d.value); });
    var H = opts.height || 280;
    var tooltip = getTooltip(host);
    if (tooltip) tooltip.hidden = true;
    if (!data.length) {
      showEmpty(host, opts.emptyText, H);
      return;
    }
    var W = Math.max(260, Math.floor(host.clientWidth || 600));
    host.style.height = H + 'px';
    clear(host);

    var margin = { top: 34, right: 18, bottom: 34, left: 56 };
    if (W < 420) margin.left = 48;
    var plotW = W - margin.left - margin.right;
    var plotH = H - margin.top - margin.bottom;
    var y0 = margin.top + plotH;

    var maxVal = 0;
    var maxIndex = -1;
    data.forEach(function (d, i) {
      if (d.value > maxVal) { maxVal = d.value; maxIndex = i; }
    });
    var refVal = opts.refLine && opts.refLine.value > 0 ? opts.refLine.value : 0;
    var includeRef = refVal > 0 && maxVal > 0 && refVal <= maxVal * 2.5;
    var peak = Math.max(maxVal, includeRef ? refVal : 0, 0.0001);
    var scale = niceScale(peak, 4);
    var maxY = scale.max;

    var svg = svgEl('svg', {
      width: W, height: H, viewBox: '0 0 ' + W + ' ' + H,
      role: 'img', tabindex: '0',
      'aria-label': (opts.ariaLabel || '柱状图') + '。可使用左右方向键查看各柱数值，或切换表格视图。'
    });
    svg.classList.add('chart-svg');

    function y(v) { return margin.top + plotH - (v / maxY) * plotH; }

    // Gridlines and y-axis ticks.
    scale.ticks.forEach(function (t, i) {
      var ty = y(t);
      if (i > 0) {
        svg.appendChild(svgEl('line', {
          x1: margin.left, x2: margin.left + plotW, y1: ty, y2: ty,
          class: 'gridline'
        }));
      }
      svg.appendChild(svgEl('text', {
        x: margin.left - 8, y: ty + 3.5, 'text-anchor': 'end', class: 'axis-text'
      }, opts.formatAxis(t)));
    });
    svg.appendChild(svgEl('line', {
      x1: margin.left, x2: margin.left + plotW, y1: y0, y2: y0, class: 'baseline'
    }));

    // Bars.
    var n = data.length;
    var band = plotW / n;
    var barW = Math.min(24, Math.max(2, band - (n <= 8 ? 8 : 4)));
    var bars = [];
    data.forEach(function (d, i) {
      var x = margin.left + band * i + (band - barW) / 2;
      if (d.value > 0) {
        var h = Math.max(2, (d.value / maxY) * plotH);
        var by = y0 - h;
        var bar = svgEl('path', { d: roundedTopBar(x, by, barW, h, 4), class: 'bar' });
        svg.appendChild(bar);
        bars.push(bar);
      } else {
        bars.push(null);
      }
    });

    // Selective direct label: the peak bar only.
    if (maxIndex >= 0 && maxVal > 0) {
      var cxMax = margin.left + band * maxIndex + band / 2;
      var byMax = y(maxVal);
      var lx = Math.max(margin.left + 24, Math.min(margin.left + plotW - 24, cxMax));
      var directFmt = typeof opts.formatDirect === 'function' ? opts.formatDirect : opts.formatValue;
      svg.appendChild(svgEl('text', {
        x: lx, y: Math.max(12, byMax - 7), 'text-anchor': 'middle', class: 'value-label'
      }, directFmt(maxVal)));
    }

    // X labels: all for 7 bars, sparse for 30 bars, always including today.
    var idxs = [];
    var step = n <= 8 ? 1 : Math.ceil(n / 6);
    for (var i = 0; i < n; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== n - 1) {
      if (idxs.length > 1 && (n - 1 - idxs[idxs.length - 1]) < step * 0.6) idxs.pop();
      idxs.push(n - 1);
    }
    idxs.forEach(function (idx) {
      var cx = margin.left + band * idx + band / 2;
      var d = data[idx];
      svg.appendChild(svgEl('text', {
        x: cx, y: y0 + 19, 'text-anchor': 'middle',
        class: 'x-label' + (d.isToday ? ' is-today' : '')
      }, d.shortLabel || d.label || ''));
    });

    // Reference line (e.g. daily budget) drawn over bars, in secondary ink.
    if (includeRef) {
      var ry = y(refVal);
      svg.appendChild(svgEl('line', {
        x1: margin.left, x2: margin.left + plotW, y1: ry, y2: ry, class: 'ref-line'
      }));
      var rly = ry - 7;
      if (rly < 12) rly = Math.min(y0 - 6, ry + 15);
      svg.appendChild(svgEl('text', {
        x: margin.left + plotW - 2, y: rly, 'text-anchor': 'end', class: 'ref-label'
      }, opts.refLine.label));
    }

    // Interaction layer: pointer + keyboard share one active-index model.
    var active = -1;
    function hide() {
      if (active >= 0 && bars[active]) bars[active].classList.remove('is-active');
      active = -1;
      if (tooltip) tooltip.hidden = true;
    }
    function activate(i) {
      if (i < 0 || i >= n) { hide(); return; }
      if (active >= 0 && bars[active]) bars[active].classList.remove('is-active');
      active = i;
      if (bars[i]) bars[i].classList.add('is-active');
      if (!tooltip) return;
      setTooltipContent(tooltip, opts, data[i]);
      var cx = margin.left + band * i + band / 2;
      var by = data[i].value > 0 ? y(data[i].value) : y0;
      positionTooltip(tooltip, W, H, cx, by);
    }
    svg.addEventListener('pointermove', function (ev) {
      var rect = svg.getBoundingClientRect();
      var px = (ev.clientX - rect.left) * (W / rect.width);
      var i = Math.floor((px - margin.left) / band);
      if (i >= 0 && i < n) activate(i); else hide();
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', function () {
      if (active < 0) activate(n - 1);
    });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', function (ev) {
      var next = active;
      if (ev.key === 'ArrowRight') next = Math.min(n - 1, active < 0 ? 0 : active + 1);
      else if (ev.key === 'ArrowLeft') next = Math.max(0, active < 0 ? n - 1 : active - 1);
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = n - 1;
      else if (ev.key === 'Escape') { hide(); return; }
      else return;
      ev.preventDefault();
      activate(next);
    });

    host.appendChild(svg);
  }

  /* ------------------------------ area chart ----------------------------- */

  function areaChart(host, opts) {
    var data = (opts.data || []).filter(function (d) { return d && isFinite(d.t) && isFinite(d.value); })
      .slice().sort(function (a, b) { return a.t - b.t; });
    var H = opts.height || 280;
    var tooltip = getTooltip(host);
    if (tooltip) tooltip.hidden = true;
    if (!data.length) {
      showEmpty(host, opts.emptyText, H);
      return;
    }
    var W = Math.max(260, Math.floor(host.clientWidth || 600));
    host.style.height = H + 'px';
    clear(host);

    var margin = { top: 34, right: 20, bottom: 34, left: 56 };
    if (W < 420) margin.left = 48;
    var plotW = W - margin.left - margin.right;
    var plotH = H - margin.top - margin.bottom;
    var y0 = margin.top + plotH;

    var maxVal = 0;
    data.forEach(function (d) { if (d.value > maxVal) maxVal = d.value; });
    var scale = niceScale(Math.max(maxVal, 0.0001), 4);
    var maxY = scale.max;

    var tMin = data[0].t;
    var tMax = data[data.length - 1].t;
    if (tMax <= tMin) { tMin -= 150; tMax += 150; }
    function x(t) { return margin.left + (t - tMin) / (tMax - tMin) * plotW; }
    function y(v) { return margin.top + plotH - (v / maxY) * plotH; }

    var svg = svgEl('svg', {
      width: W, height: H, viewBox: '0 0 ' + W + ' ' + H,
      role: 'img', tabindex: '0',
      'aria-label': (opts.ariaLabel || '趋势图') + '。可使用左右方向键查看各时间点数值，或切换表格视图。'
    });
    svg.classList.add('chart-svg');

    // Gridlines and y ticks.
    scale.ticks.forEach(function (t, i) {
      var ty = y(t);
      if (i > 0) {
        svg.appendChild(svgEl('line', {
          x1: margin.left, x2: margin.left + plotW, y1: ty, y2: ty, class: 'gridline'
        }));
      }
      svg.appendChild(svgEl('text', {
        x: margin.left - 8, y: ty + 3.5, 'text-anchor': 'end', class: 'axis-text'
      }, opts.formatAxis(t)));
    });
    svg.appendChild(svgEl('line', {
      x1: margin.left, x2: margin.left + plotW, y1: y0, y2: y0, class: 'baseline'
    }));

    // X ticks: evenly spaced instants over the real time domain.
    var tickN = W < 460 ? 3 : 4;
    for (var k = 0; k <= tickN; k++) {
      var tt = tMin + (tMax - tMin) * (k / tickN);
      var tx = x(tt);
      var anchor = k === 0 ? 'start' : k === tickN ? 'end' : 'middle';
      if (k === 0) tx = margin.left;
      if (k === tickN) tx = margin.left + plotW;
      svg.appendChild(svgEl('text', {
        x: tx, y: y0 + 19, 'text-anchor': anchor, class: 'x-label'
      }, opts.formatTime(tt)));
    }

    // Area + line.
    var lineD = data.map(function (d, i) {
      return (i === 0 ? 'M' : 'L') + x(d.t).toFixed(2) + ',' + y(d.value).toFixed(2);
    }).join(' ');
    if (data.length > 1) {
      var areaD = lineD + ' L' + x(data[data.length - 1].t).toFixed(2) + ',' + y0 +
        ' L' + x(data[0].t).toFixed(2) + ',' + y0 + ' Z';
      svg.appendChild(svgEl('path', { d: areaD, class: 'area' }));
      svg.appendChild(svgEl('path', { d: lineD, class: 'line' }));
    }

    // End marker + selective direct label at the latest point.
    var last = data[data.length - 1];
    var lx = x(last.t);
    var ly = y(last.value);
    svg.appendChild(svgEl('circle', { cx: lx, cy: ly, r: 4.5, class: 'end-dot' }));
    var labelY = ly - 11;
    if (labelY < 12) labelY = ly + 18;
    var labelAnchor = lx > margin.left + plotW - 64 ? 'end' : 'middle';
    var labelX = lx;
    if (labelAnchor === 'end') labelX = Math.max(margin.left, lx - 8);
    var directAreaFmt = typeof opts.formatDirect === 'function' ? opts.formatDirect : opts.formatValue;
    svg.appendChild(svgEl('text', {
      x: labelX, y: labelY, 'text-anchor': labelAnchor, class: 'value-label'
    }, directAreaFmt(last.value)));

    // Crosshair + active dot (hidden until interaction).
    var crosshair = svgEl('line', {
      x1: 0, x2: 0, y1: margin.top, y2: y0, class: 'crosshair', style: 'display:none'
    });
    var focusDot = svgEl('circle', { cx: 0, cy: 0, r: 4.5, class: 'focus-dot', style: 'display:none' });
    svg.appendChild(crosshair);
    svg.appendChild(focusDot);

    var active = -1;
    function hide() {
      active = -1;
      crosshair.style.display = 'none';
      focusDot.style.display = 'none';
      if (tooltip) tooltip.hidden = true;
    }
    function activate(i) {
      if (i < 0 || i >= data.length) { hide(); return; }
      active = i;
      var d = data[i];
      var dx = x(d.t);
      var dy = y(d.value);
      crosshair.setAttribute('x1', dx);
      crosshair.setAttribute('x2', dx);
      crosshair.style.display = '';
      focusDot.setAttribute('cx', dx);
      focusDot.setAttribute('cy', dy);
      focusDot.style.display = '';
      if (!tooltip) return;
      setTooltipContent(tooltip, opts, d);
      positionTooltip(tooltip, W, H, dx, dy - 4);
    }
    function nearest(px) {
      var best = 0;
      var bestDist = Infinity;
      for (var i = 0; i < data.length; i++) {
        var dist = Math.abs(x(data[i].t) - px);
        if (dist < bestDist) { bestDist = dist; best = i; }
      }
      return best;
    }
    svg.addEventListener('pointermove', function (ev) {
      var rect = svg.getBoundingClientRect();
      var px = (ev.clientX - rect.left) * (W / rect.width);
      if (px < margin.left - 8 || px > margin.left + plotW + 8) { hide(); return; }
      activate(nearest(px));
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('pointerdown', function (ev) {
      var rect = svg.getBoundingClientRect();
      var px = (ev.clientX - rect.left) * (W / rect.width);
      if (px >= margin.left - 8 && px <= margin.left + plotW + 8) activate(nearest(px));
    });
    svg.addEventListener('focus', function () {
      if (active < 0) activate(data.length - 1);
    });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', function (ev) {
      var next = active;
      if (ev.key === 'ArrowRight') next = Math.min(data.length - 1, active < 0 ? 0 : active + 1);
      else if (ev.key === 'ArrowLeft') next = Math.max(0, active < 0 ? data.length - 1 : active - 1);
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = data.length - 1;
      else if (ev.key === 'Escape') { hide(); return; }
      else return;
      ev.preventDefault();
      activate(next);
    });

    host.appendChild(svg);
  }

  window.TPDCharts = { barChart: barChart, areaChart: areaChart };
})();
