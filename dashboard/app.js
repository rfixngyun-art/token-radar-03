// Token Radar dashboard: renders window.RADAR4 with no network.
// Views: board, detail (#p=slug), ledger, live, method. Filters, sorting,
// CSV export and a two-row compare, all client-side.
(function () {
  'use strict';
  var D = window.RADAR4;
  if (!D) { document.getElementById('strip').textContent = 'No data: data.js did not load.'; return; }

  var $ = function (id) { return document.getElementById(id); };
  var fmt$ = function (n) {
    var s = String(Math.trunc(Math.abs(n))).split('');
    var g = [];
    for (var i = s.length; i > 0; i -= 3) g.unshift(s.slice(Math.max(0, i - 3), i).join(''));
    return (n < 0 ? '-$' : '$') + g.join(',');
  };
  var fmtN = function (n) { return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  // ---- integrity strip + self-check (computed live from the data) ----
  function selfCheck() {
    var ok = true, why = '';
    if (rows.length < 100) { ok = false; why = 'fewer than 100 rows'; }
    for (var i = 0; i < rows.length && ok; i++) {
      if (rows[i].rank !== i + 1) { ok = false; why = 'ranks are not 1..N'; break; }
      if (i > 0 && rows[i].expected_value_usd > rows[i - 1].expected_value_usd) { ok = false; why = 'values rise down the board'; break; }
      if (!rows[i].farm || rows[i].farm.steps.length < 3 || rows[i].farm.steps.length > 12) { ok = false; why = 'a row lacks a 3-12 step plan'; break; }
    }
    return { ok: ok, why: why };
  }
  var check = selfCheck();
  $('strip').innerHTML =
    'board sha256 <b>' + esc(D.board_sha256.slice(0, 16)) + '&hellip;</b> &middot; dossier <b>' + fmtN(D.dossier_bytes) + ' B</b><br>' +
    'model <b>' + esc(D.model_version) + '</b> &middot; ' + D.counts.protocols + ' protocols &middot; ' + D.counts.board + ' ranked &middot; as of ' + esc(D.as_of) + '<br>' +
    'self-check: <b>' + (check.ok ? 'PASS' : 'FAIL ' + esc(check.why)) + '</b> (' + rows.length + ' rows, ranks 1..' + rows.length + ', values fall)';
  $('footMeta').textContent = 'Source: ' + D.source + '. Snapshot floor ' + fmt$(D.floor_usd) + '. Board sha256 ' + D.board_sha256 + '.';

  // ---- KPIs + the "how" numbers ----
  var v = D.verdict_counts;
  $('kpis').innerHTML = [
    [fmtN(D.counts.protocols), 'protocols in snapshot'],
    [fmtN(D.counts.board), 'ranked pre-token'],
    [fmtN(D.counts.set_aside), 'set aside as derivatives'],
    [fmtN(D.counts.live_priced), 'already trading, priced'],
    [v.farm, 'farm verdicts'], [v.thin, 'thin verdicts'], [v.skip, 'skip verdicts'],
    ['x' + D.value_tests.loo, 'blind miss, leave-one-out'],
    ['x' + D.value_tests.walk_forward, 'blind miss, walk-forward'],
    [D.odds.brier_held_out, 'launch-odds Brier, held out'],
  ].map(function (k) { return '<div class="kpi"><div class="v">' + k[0] + '</div><div class="k">' + k[1] + '</div></div>'; }).join('');
  document.querySelectorAll('[data-bind]').forEach(function (el) {
    var map = { loo: 'x' + D.value_tests.loo, wf: 'x' + D.value_tests.walk_forward, sloo: 'x' + D.value_tests.starter_loo, swf: 'x' + D.value_tests.starter_walk_forward, brier: D.odds.brier_held_out, bbase: D.odds.brier_base };
    el.textContent = map[el.getAttribute('data-bind')] || '';
  });

  // ---- filter controls ----
  var cats = {}, chains = {};
  rows.forEach(function (r) { if (r.category) cats[r.category] = 1; r.chains.forEach(function (c) { chains[c] = 1; }); });
  Object.keys(cats).sort().forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; $('fcat').appendChild(o); });
  Object.keys(chains).sort().forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; $('fchain').appendChild(o); });

  var state = { q: '', cat: '', verdict: '', chain: '', sort: 'expected', dir: -1, view: 'board', compare: [] };

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0)) return false;
      return true;
    });
    var key = { expected: 'expected_value_usd', fitted: 'fitted_value_usd', odds: 'launch_odds', tvl: 'tvl_usd', age: 'age_days', net: 'net_usd' }[state.sort];
    list.sort(function (a, b) {
      var av = a[key] == null ? -Infinity : a[key], bv = b[key] == null ? -Infinity : b[key];
      return (av - bv) * state.dir || (a.slug < b.slug ? -1 : 1);
    });
    return list;
  }

  function pill(verdict) { return '<span class="pill ' + verdict + '">' + verdict + '</span>'; }

  function renderBoard() {
    var list = filtered();
    var h = '<table><thead><tr>' +
      '<th></th><th data-k="rank">#</th><th data-k="name">Protocol</th><th data-k="category">Category</th><th>Chains</th>' +
      '<th class="num" data-k="tvl">TVL</th><th class="num" data-k="change">7d</th><th class="num" data-k="fitted">Fitted</th>' +
      '<th class="num" data-k="odds">Odds</th><th class="num" data-k="expected">Expected</th><th class="num">Rank #</th><th>Verdict</th><th class="num" data-k="net">Farm net</th>' +
      '</tr></thead><tbody>';
    list.forEach(function (r) {
      var sel = state.compare.indexOf(r.slug) >= 0 ? ' class="sel"' : '';
      h += '<tr' + sel + '><td><input type="checkbox" data-cmp="' + r.slug + '"' + (sel ? ' checked' : '') + ' aria-label="Compare ' + esc(r.name) + '"></td>' +
        '<td>' + r.rank + '</td><td><a href="#p=' + r.slug + '">' + esc(r.name) + '</a><br><span class="small">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td><td>' + esc(r.chains[0] || '—') + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '') + '</td>' +
        '<td class="num">' + fmt$(r.tvl_usd) + '</td><td class="num">' + (r.change_7d == null ? '—' : r.change_7d.toFixed(1) + '%') + '</td>' +
        '<td class="num">' + fmt$(r.fitted_value_usd) + '</td><td class="num">' + r.launch_odds.toFixed(2) + '</td>' +
        '<td class="num"><b>' + fmt$(r.expected_value_usd) + '</b></td><td class="num">#' + r.rank_lo + '–' + r.rank_hi + '</td>' +
        '<td>' + pill(r.verdict) + '</td><td class="num">' + fmt$(r.net_usd) + '</td></tr>';
    });
    h += '</tbody></table><p class="muted">' + list.length + ' of ' + rows.length + ' rows. Click a protocol for its detail, farm plan and peers. Tick two rows to compare them.</p>';
    $('boardWrap').innerHTML = h;
    $('boardWrap').querySelectorAll('th[data-k]').forEach(function (th) {
      th.addEventListener('click', function () {
        var map = { rank: 'expected', name: 'expected', category: 'expected', tvl: 'tvl', change: 'expected', fitted: 'fitted', odds: 'odds', expected: 'expected', net: 'net' };
        var k = map[th.getAttribute('data-k')] || 'expected';
        if (state.sort === k) state.dir = -state.dir; else { state.sort = k; state.dir = -1; }
        $('sort').value = state.sort;
        renderBoard();
      });
    });
    $('boardWrap').querySelectorAll('input[data-cmp]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        var s = cb.getAttribute('data-cmp');
        if (cb.checked) { if (state.compare.length < 2) state.compare.push(s); else { cb.checked = false; return; } }
        else state.compare = state.compare.filter(function (x) { return x !== s; });
        updateCompareBtn();
        renderBoard();
      });
    });
  }

  function updateCompareBtn() {
    var b = $('compareBtn');
    b.disabled = state.compare.length !== 2;
    b.textContent = 'Compare (' + state.compare.length + ')';
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) { $('detailWrap').innerHTML = '<div class="note">No ranked protocol with slug ' + esc(slug) + '.</div>'; return; }
    var f = r.farm;
    var steps = f.steps.map(function (s) { return '<li><b>Day ' + s.day + '.</b> ' + esc(s.text) + ' <span class="small">Gas $' + s.spendUsd + ' &middot; ' + s.minutes + ' min &middot; ' + s.tx + ' tx</span></li>'; }).join('');
    var peers = r.peers.map(function (p) { return '<tr><td>' + esc(p.name) + '</td><td class="num">' + fmt$(p.tvl_usd) + '</td><td class="num">' + fmt$(p.mcap_usd) + '</td><td class="num">' + p.multiple.toFixed(2) + 'x</td></tr>'; }).join('');
    $('detailWrap').innerHTML =
      '<div class="detail"><p><a href="#">&larr; Back to the board</a></p>' +
      '<h2>' + esc(r.name) + ' <span class="small">#' + r.rank + ' &middot; rank range #' + r.rank_lo + '–' + r.rank_hi + '</span></h2>' +
      '<p class="meta">' + esc(r.category || 'No category') + ' &middot; ' + esc(r.chains.join(', ')) + ' &middot; listed ' + (r.listed_at || 'date unknown') + (r.age_days == null ? '' : ' (' + r.age_days + ' days)') + ' &middot; TVL ' + fmt$(r.tvl_usd) + ' &middot; 7d ' + (r.change_7d == null ? '—' : r.change_7d.toFixed(1) + '%') + '</p>' +
      '<p>' + esc(r.explain) + '</p>' +
      '<div class="grid">' +
      '<div class="card"><h3>Expected launch value</h3><div class="big">' + fmt$(r.expected_value_usd) + '</div><div class="muted">fitted ' + fmt$(r.fitted_value_usd) + ' &times; odds ' + r.launch_odds.toFixed(2) + '</div></div>' +
      '<div class="card"><h3>Farm verdict</h3><div class="big">' + pill(r.verdict) + '</div><div class="muted">net ' + fmt$(r.net_usd) + ' &middot; ' + fmt$(r.net_per_hour_usd) + '/hour &middot; ' + f.hold_days + ' days &middot; $' + f.capital_usd + ' capital</div></div>' +
      '<div class="card"><h3>What moves the value</h3><div class="muted">If TVL doubled, fitted value ' + fmt$(r.tvl_double_usd) + '. If TVL halved, ' + fmt$(r.tvl_half_usd) + '. The curve bends: the multiple flattens as protocols grow.</div></div>' +
      '</div>' +
      '<div class="grid">' +
      '<div class="card"><h3>Nearest traded peers</h3><table><thead><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Multiple</th></tr></thead><tbody>' + peers + '</tbody></table><p class="small">The three traded tokens closest in size. Their multiples are what the curve is fitted through.</p></div>' +
      '<div class="card"><h3>Farm waterfall</h3><table><tbody>' +
      '<tr><td>Expected airdrop</td><td class="num">' + fmt$(f.expected_airdrop_usd) + '</td></tr>' +
      '<tr><td>Gas (' + f.tx_count + ' tx)</td><td class="num">−' + fmt$(f.gas_usd) + '</td></tr>' +
      '<tr><td>Time (' + f.time_minutes + ' min at $15/h)</td><td class="num">−' + fmt$(f.time_cost_usd) + '</td></tr>' +
      '<tr><td><b>Net</b></td><td class="num"><b>' + fmt$(r.net_usd) + '</b></td></tr>' +
      '<tr><td>T-bill on the capital (' + (D.economics.tbill_rate * 100).toFixed(1) + '%)</td><td class="num">' + fmt$(f.tbill_usd) + '</td></tr>' +
      '</tbody></table><p class="small">Farm beats the time value; thin is positive but below it; skip is negative. The T-bill is shown beside the net, not inside it.</p></div>' +
      '</div>' +
      '<h3>Farm plan — 10 steps</h3><ol class="steps">' + steps + '</ol></div>';
  }

  function renderLedger() {
    var lanes = ['ranked', 'set-aside', 'live-priced', 'live-unpriced'];
    var h = '<p class="muted">Every one of the ' + D.counts.protocols + ' protocols in the snapshot, in one lane each. Ranked: on the board. Set aside: pre-token but a derivative of a traded token. Live: already trading.</p><table><thead><tr><th>Protocol</th><th>Category</th><th>Lane</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Multiple</th><th>Note</th></tr></thead><tbody>';
    D.ledger.forEach(function (e) {
      h += '<tr><td>' + (e.rank ? '<a href="#p=' + e.slug + '">' + esc(e.name) + '</a>' : esc(e.name)) + '<br><span class="small">' + esc(e.slug) + '</span></td>' +
        '<td>' + esc(e.category || '—') + '</td><td><span class="pill lane-' + e.lane + '">' + e.lane + '</span>' + (e.rank ? ' #' + e.rank : '') + '</td>' +
        '<td class="num">' + fmt$(e.tvl_usd) + '</td><td class="num">' + (e.mcap_usd == null ? '—' : fmt$(e.mcap_usd)) + '</td>' +
        '<td class="num">' + (e.multiple == null ? '—' : e.multiple.toFixed(2) + 'x') + '</td><td>' + esc(e.note) + '</td></tr>';
    });
    $('ledgerWrap').innerHTML = h + '</tbody></table>';
  }

  function renderLive() {
    var h = '<p class="muted">The ' + D.live.length + ' traded tokens the size curve is fitted on, by market cap. These are the anchors: a pre-token protocol is worth what traded protocols of its size are worth.</p><table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Multiple</th></tr></thead><tbody>';
    D.live.forEach(function (e) {
      h += '<tr><td>' + esc(e.name) + '<br><span class="small">' + esc(e.slug) + '</span></td><td>' + esc(e.category || '—') + '</td>' +
        '<td class="num">' + fmt$(e.tvl_usd) + '</td><td class="num">' + fmt$(e.mcap_usd) + '</td><td class="num">' + e.multiple.toFixed(2) + 'x</td></tr>';
    });
    $('liveWrap').innerHTML = h + '</tbody></table>';
  }

  function termTable(terms) {
    return '<table><thead><tr><th>Term</th><th class="num">Leave-one-out</th><th class="num">Walk-forward</th><th class="num">Five-fold</th><th>Kept?</th><th>Why</th></tr></thead><tbody>' +
      terms.map(function (t) {
        return '<tr><td>' + esc(t.term) + '</td><td class="num">x' + t.loo.toFixed(2) + '</td><td class="num">x' + t.walk_forward.toFixed(2) + '</td><td class="num">x' + t.cv5.toFixed(2) + '</td>' +
          '<td class="' + (t.kept ? 'kept' : 'dropped') + '">' + (t.kept ? 'kept' : 'dropped') + '</td><td>' + esc(t.why) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function renderMethod() {
    var vt = D.value_tests, ot = D.odds;
    var h = '<div class="method"><h2>Value model</h2>' +
      '<p>Fitted value: log10(market cap) = ' + D.curve.intercept.toFixed(4) + ' + ' + D.curve.slope.toFixed(4) + ' &times; log10(TVL) + ' + D.curve.bend.toFixed(4) + ' &times; (log10(TVL) &minus; 7.5)<sup>2</sup>, fitted on ' + D.counts.live_priced + ' traded tokens. ' +
      'Blind miss x' + vt.loo + ' leave-one-out and x' + vt.walk_forward + ' walk-forward, against the starter&rsquo;s flat median multiple at x' + vt.starter_loo + ' and x' + vt.starter_walk_forward + '. Five-fold x' + vt.cv5 + ', expanding walk-forward x' + vt.expanding_wf + ', R&sup2; ' + vt.r2 + '.</p>' +
      termTable(vt.terms) +
      '<h2>Launch odds</h2>' +
      '<p>Logistic model on ' + D.counts.genuine + ' genuine protocols. Held-out Brier ' + ot.brier_held_out + ' against a base-rate ' + ot.brier_base + ' (second split ' + ot.brier_split_b + ', third split ' + ot.brier_split_c + '). Features: ' + D.odds.features.join(', ') + '. Weights: [' + ot.weights.map(function (w) { return w.toFixed(3); }).join(', ') + '].</p>' +
      '<table><thead><tr><th>Feature set</th><th class="num">Brier, split A</th><th class="num">Brier, split B</th><th class="num">Brier, split C</th><th>Kept?</th><th>Why</th></tr></thead><tbody>' +
      D.odds_tests.map(function (t) {
        return '<tr><td>' + esc(t.label) + '</td><td class="num">' + t.brier_a.toFixed(3) + '</td><td class="num">' + t.brier_b.toFixed(3) + '</td><td class="num">' + t.brier_c.toFixed(3) + '</td>' +
          '<td class="' + (t.kept ? 'kept' : 'dropped') + '">' + (t.kept ? 'kept' : 'dropped') + '</td><td>' + esc(t.note) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<h2>Farm economics</h2><p>Expected airdrop = fitted value &times; launch odds &times; ' + (D.economics.farmer_allocation * 100) + '% farmer allocation, split over ' + fmtN(D.economics.assumed_wallets) + ' assumed qualifying wallets. Gas priced by chain (Ethereum $8, Bitcoin $2, else $1). Time at $' + D.economics.time_value_usd_per_hour + ' an hour. T-bill ' + (D.economics.tbill_rate * 100) + '% shown beside the net.</p>' +
      '<h2>Fit notes</h2>' + D.fit_notes.map(function (n) { return '<div class="note">' + esc(n) + '</div>'; }).join('') + '</div>';
    $('methodWrap').innerHTML = h;
  }

  function renderCompare() {
    if (state.compare.length !== 2) { $('compareWrap').hidden = true; return; }
    var a = bySlug[state.compare[0]], b = bySlug[state.compare[1]];
    function col(r) {
      return '<div class="card"><h3>#' + r.rank + ' ' + esc(r.name) + '</h3>' +
        '<table><tbody>' +
        '<tr><td>Expected value</td><td class="num"><b>' + fmt$(r.expected_value_usd) + '</b></td></tr>' +
        '<tr><td>Fitted value</td><td class="num">' + fmt$(r.fitted_value_usd) + '</td></tr>' +
        '<tr><td>Launch odds</td><td class="num">' + r.launch_odds.toFixed(2) + '</td></tr>' +
        '<tr><td>Rank range</td><td class="num">#' + r.rank_lo + '–' + r.rank_hi + '</td></tr>' +
        '<tr><td>TVL</td><td class="num">' + fmt$(r.tvl_usd) + '</td></tr>' +
        '<tr><td>7-day change</td><td class="num">' + (r.change_7d == null ? '—' : r.change_7d.toFixed(1) + '%') + '</td></tr>' +
        '<tr><td>Age</td><td class="num">' + (r.age_days == null ? '—' : r.age_days + ' days') + '</td></tr>' +
        '<tr><td>Farm verdict</td><td class="num">' + pill(r.verdict) + '</td></tr>' +
        '<tr><td>Farm net</td><td class="num">' + fmt$(r.net_usd) + ' (' + fmt$(r.net_per_hour_usd) + '/h)</td></tr>' +
        '<tr><td>TVL doubled &rarr; fitted</td><td class="num">' + fmt$(r.tvl_double_usd) + '</td></tr>' +
        '<tr><td>TVL halved &rarr; fitted</td><td class="num">' + fmt$(r.tvl_half_usd) + '</td></tr>' +
        '</tbody></table><p>' + esc(r.explain) + '</p></div>';
    }
    $('compareWrap').innerHTML = '<div class="grid">' + col(a) + col(b) + '</div>';
    $('compareWrap').hidden = false;
  }

  function show(view) {
    state.view = view;
    ['boardWrap', 'detailWrap', 'ledgerWrap', 'liveWrap', 'methodWrap'].forEach(function (id) { $(id).hidden = true; });
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-view') === view); });
    if (view === 'board') { $('boardWrap').hidden = false; renderBoard(); }
    if (view === 'ledger') { $('ledgerWrap').hidden = false; renderLedger(); }
    if (view === 'live') { $('liveWrap').hidden = false; renderLive(); }
    if (view === 'method') { $('methodWrap').hidden = false; renderMethod(); }
    renderCompare();
  }

  function route() {
    var hash = location.hash.slice(1);
    var params = new URLSearchParams(hash.replace(/;/g, '&'));
    var slug = params.get('p');
    if (slug) {
      show('board');
      $('boardWrap').hidden = true;
      $('detailWrap').hidden = false;
      renderDetail(slug);
      return;
    }
    var view = params.get('view') || 'board';
    if (params.get('verdict')) { state.verdict = params.get('verdict'); $('fverdict').value = state.verdict; }
    if (params.get('category')) { state.cat = params.get('category'); $('fcat').value = state.cat; }
    show(['board', 'ledger', 'live', 'method'].indexOf(view) >= 0 ? view : 'board');
  }

  document.querySelectorAll('#tabs button').forEach(function (b) {
    b.addEventListener('click', function () { location.hash = 'view=' + b.getAttribute('data-view'); });
  });
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  $('fcat').addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
  $('fverdict').addEventListener('change', function (e) { state.verdict = e.target.value; renderBoard(); });
  $('fchain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; state.dir = -1; renderBoard(); });
  $('csv').addEventListener('click', function () {
    var head = 'rank,slug,name,category,chains,tvl_usd,change_7d,fitted_value_usd,launch_odds,expected_value_usd,rank_lo,rank_hi,verdict,net_usd\n';
    var body = filtered().map(function (r) {
      return [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', '"' + (r.category || '').replace(/"/g, '""') + '"', '"' + r.chains.join(';') + '"', r.tvl_usd, r.change_7d == null ? '' : r.change_7d, r.fitted_value_usd, r.launch_odds.toFixed(4), r.expected_value_usd, r.rank_lo, r.rank_hi, r.verdict, r.net_usd].join(',');
    }).join('\n');
    var blob = new Blob([head + body], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'token-radar-board.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('compareBtn').addEventListener('click', function () { renderCompare(); $('compareWrap').scrollIntoView(); });
  window.addEventListener('hashchange', route);
  route();
})();
