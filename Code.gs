/**
 * LAPORAN SUPPLY MATERIAL — otomatis dari Gudang Pro ke Google Sheets
 * Cara pasang: lihat panduan. Fungsi yang dipakai: menu "Gudang Pro" di atas sheet.
 */
var CFG = {
  SUPABASE_URL: 'https://txvgclavcmhyxamxgvsi.supabase.co',   // project Gudang Pro
  INCLUDE_ARCHIVED: false,        // true = PI yang diarsipkan ikut
  AUTO_MENIT: 10,                 // interval auto-update: 1, 5, 10, 15 atau 30
  JUDUL: 'SUPPLY MATERIAL ' + new Date().getFullYear()
};
var NDATE = 10, C_DATE0 = 7, C_BAL = 17, C_ST = 18;   // kolom: A No, B PI, C Brand, D Spesifikasi, E QTY PI, F QTY IN, G..P tanggal, Q Balance, R Status
var BLN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/* ============ MENU ============ */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Gudang Pro')
    .addItem('🔄 Perbarui sekarang', 'perbaruiSekarang')
    .addItem('🔑 Pengaturan koneksi', 'pengaturan')
    .addSeparator()
    .addItem('⏱️ Aktifkan auto-update', 'aktifkanAuto')
    .addItem('⏹️ Matikan auto-update', 'matikanAuto')
    .addToUi();
}
function pengaturan() {
  var ui = SpreadsheetApp.getUi(), p = PropertiesService.getScriptProperties();
  var k = ui.prompt('Koneksi Gudang Pro (1/3)', 'Tempel ANON KEY Supabase Gudang Pro (dari config.js: GUDANG_KEY):', ui.ButtonSet.OK_CANCEL);
  if (k.getSelectedButton() !== ui.Button.OK) return;
  var e = ui.prompt('Koneksi Gudang Pro (2/3)', 'Email akun khusus baca (bukan akun Admin):', ui.ButtonSet.OK_CANCEL);
  if (e.getSelectedButton() !== ui.Button.OK) return;
  var w = ui.prompt('Koneksi Gudang Pro (3/3)', 'Password akun tersebut:', ui.ButtonSet.OK_CANCEL);
  if (w.getSelectedButton() !== ui.Button.OK) return;
  p.setProperties({ ANON_KEY: k.getResponseText().trim(), EMAIL: e.getResponseText().trim(), PASSWORD: w.getResponseText() });
  p.deleteProperty('HASH'); CacheService.getScriptCache().remove('TOKEN');
  ui.alert('Tersimpan. Sekarang pilih menu Gudang Pro → Perbarui sekarang.');
}
function aktifkanAuto() {
  matikanAuto();
  ScriptApp.newTrigger('perbaruiOtomatis').timeBased().everyMinutes(CFG.AUTO_MENIT).create();
  SpreadsheetApp.getUi().alert('Auto-update aktif: tiap ' + CFG.AUTO_MENIT + ' menit. Sheet hanya ditulis ulang bila ada data yang berubah.');
}
function matikanAuto() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'perbaruiOtomatis') ScriptApp.deleteTrigger(t); });
}
function perbaruiSekarang() {
  try { var r = perbarui(true); SpreadsheetApp.getActive().toast(r, 'Gudang Pro', 6); }
  catch (e) { SpreadsheetApp.getUi().alert('❌ Gagal memperbarui: ' + (e && e.message || e)); }
}
function perbaruiOtomatis() { try { perbarui(false); } catch (e) { console.error(e); } }

/* ============ AMBIL DATA (Supabase REST) ============ */
function sbToken_() {
  var c = CacheService.getScriptCache(), t = c.get('TOKEN'); if (t) return t;
  var p = PropertiesService.getScriptProperties().getProperties();
  if (!p.ANON_KEY || !p.EMAIL) throw new Error('Koneksi belum diatur. Pakai menu Gudang Pro → Pengaturan koneksi.');
  var res = UrlFetchApp.fetch(CFG.SUPABASE_URL + '/auth/v1/token?grant_type=password', { method: 'post', contentType: 'application/json', headers: { apikey: p.ANON_KEY }, payload: JSON.stringify({ email: p.EMAIL, password: p.PASSWORD }), muteHttpExceptions: true });
  var j = JSON.parse(res.getContentText());
  if (!j.access_token) throw new Error('Login Gudang Pro gagal: ' + (j.error_description || j.msg || j.message || res.getResponseCode()));
  c.put('TOKEN', j.access_token, 3000);
  return j.access_token;
}
function ambilSemua_(tabel, kolom, ekstra) {
  var p = PropertiesService.getScriptProperties().getProperties(), tok = sbToken_(), out = [], dari = 0;
  for (;;) {
    var url = CFG.SUPABASE_URL + '/rest/v1/' + tabel + '?select=' + kolom + '&order=id.asc' + (ekstra || '');
    var res = UrlFetchApp.fetch(url, { headers: { apikey: p.ANON_KEY, Authorization: 'Bearer ' + tok, 'Range-Unit': 'items', Range: dari + '-' + (dari + 999) }, muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code !== 200 && code !== 206) throw new Error('Gagal membaca ' + tabel + ' (' + code + '): ' + res.getContentText().slice(0, 200));
    var rows = JSON.parse(res.getContentText()); out = out.concat(rows);
    if (rows.length < 1000) break; dari += 1000;
  }
  return out;
}

/* ============ HITUNG (sama dengan Dashboard) ============ */
function hitungItems_(hdr, det, mas, kel, pm) {
  var H = {}; hdr.forEach(function (h) { H[h.id] = h; });
  var butuh = {}; pm.forEach(function (x) { if (x.tanggal_dibutuhkan) butuh[x.id] = String(x.tanggal_dibutuhkan).slice(0, 10); });
  var tglK = function (r) { var m = /^Permintaan produksi #(\d+)/.exec(String(r.keterangan || '')); var b = m && butuh[Number(m[1])]; return (b && b < String(r.tanggal)) ? b : String(r.tanggal).slice(0, 10); };
  var M = {}, K = {}, mTot = {}, kTot = {};
  mas.forEach(function (r) {
    if (String(r.keterangan || '').indexOf('[📄') === 0) return;
    var q = Number(r.qty || 0), t = String(r.tanggal).slice(0, 10);
    mTot[r.detail_id] = (mTot[r.detail_id] || 0) + q; var o = M[r.detail_id] = M[r.detail_id] || {}; o[t] = (o[t] || 0) + q;
  });
  kel.forEach(function (r) {
    if (/^Pindah ke stok pendukung/i.test(r.keterangan || '')) return;
    var q = Number(r.qty || 0), t = tglK(r);
    kTot[r.detail_id] = (kTot[r.detail_id] || 0) + q; var o = K[r.detail_id] = K[r.detail_id] || {}; o[t] = (o[t] || 0) + q;
  });
  var items = [];
  det.slice().sort(function (a, b) { return (a.pi_id - b.pi_id) || (a.id - b.id); }).forEach(function (d) {
    var h = H[d.pi_id]; if (!h) return;
    if (!CFG.INCLUDE_ARCHIVED && h.is_archived) return;
    var qin = mTot[d.id] || 0, qout = kTot[d.id] || 0, qpi = Number(d.qty_pi || 0), size = d.size || '-', jenis = d.jenis || '';
    var st = qout >= qpi ? 'SELESAI' : (qout > 0 ? 'PROSES' : 'BELUM');
    items.push({
      kode: String(h.no_pi || '-').trim().split(/[\s(]/)[0], brand: String(d.brand || '').toUpperCase(),
      spec: jenis + (size !== '-' && jenis.toUpperCase().indexOf(String(size).toUpperCase()) < 0 ? ' ' + size : ''),
      qtyPi: qpi, qtyIn: qin, balance: qin - qout, status: st,
      statusTxt: st === 'PROSES' ? 'PROSES · kurang ' + String(qpi - qout).replace(/\B(?=(\d{3})+(?!\d))/g, '.') : st,
      keluar: Object.keys(K[d.id] || {}).sort().map(function (t) { return [t, K[d.id][t]]; }),
      masuk: Object.keys(M[d.id] || {}).sort().map(function (t) { return [t, M[d.id][t]]; })
    });
  });
  return items;
}

/* ============ TULIS KE SHEET ============ */
var WARNA = { BIRU: '#1F3A5F', BAND: '#E8EEF7', Z0: '#FFFFFF', Z1: '#F6F8FB', GARIS: '#D0D7E2', TEBAL: '#9FB3CF',
  ST: { SELESAI: ['#D1FAE5', '#065F46'], PROSES: ['#FEF3C7', '#92400E'], BELUM: ['#FEE2E2', '#991B1B'] } };
function lbl_(iso) { var p = String(iso).slice(0, 10).split('-'); return p[2] + '-' + BLN[Number(p[1]) - 1]; }
function perbarui(paksa) {
  var tgl = new Date();
  var hdr = ambilSemua_('pi_header', 'id,no_pi,is_archived'), det = ambilSemua_('pi_detail', 'id,pi_id,brand,jenis,size,qty_pi');
  var mas = ambilSemua_('barang_masuk', 'id,detail_id,tanggal,qty,keterangan'), kel = ambilSemua_('barang_keluar', 'id,detail_id,tanggal,qty,keterangan');
  var pm = ambilSemua_('permintaan_produksi', 'id,tanggal_dibutuhkan', '&tanggal_dibutuhkan=not.is.null');
  var items = hitungItems_(hdr, det, mas, kel, pm);
  var sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(items) + CFG.JUDUL));
  var props = PropertiesService.getScriptProperties();
  if (!paksa && props.getProperty('HASH') === sig) return 'Tidak ada perubahan data.';
  var ss = SpreadsheetApp.getActive();
  var stamp = 'Diperbarui: ' + Utilities.formatDate(tgl, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm') + '  ·  ' + items.length + ' item';
  bangunLembar_(ss, 'Request (Keluar)', 'MATERIAL REQUEST', items, 'keluar', stamp);
  bangunLembar_(ss, 'Barang Masuk', 'MATERIAL IN', items, 'masuk', stamp);
  bangunRinci_(ss, items);
  props.setProperty('HASH', sig);
  return 'Laporan diperbarui (' + items.length + ' item).';
}
function lembar_(ss, nama) {
  var s = ss.getSheetByName(nama) || ss.insertSheet(nama);
  var f = s.getFilter(); if (f) f.remove();
  s.clear(); s.setHiddenGridlines(true);
  return s;
}
function bangunLembar_(ss, nama, judulTgl, items, kunci, stamp) {
  var NC = C_ST, rows = [];
  var mk = function (bg) { return { v: new Array(NC).fill(''), bg: new Array(NC).fill(bg), fc: new Array(NC).fill('#000000'), fw: new Array(NC).fill('normal'), ha: new Array(NC).fill('center'), nf: new Array(NC).fill('General'), h: 18 }; };
  var bori = [], bawah = [];
  items.forEach(function (it, idx) {
    var z = idx % 2 ? WARNA.Z1 : WARNA.Z0, tg = it[kunci] || [], chunks = [];
    for (var i = 0; i < tg.length; i += NDATE) chunks.push(tg.slice(i, i + NDATE)); if (!chunks.length) chunks.push([]);
    var mulai = rows.length; var blok = [];
    chunks.forEach(function (ch) {
      var b = mk(z), q = mk(z); b.h = 16;
      for (var c = C_DATE0 - 1; c < C_BAL - 1; c++) { b.bg[c] = WARNA.BAND; b.nf[c] = '@'; }
      ch.forEach(function (x, i) { var c = C_DATE0 - 1 + i; b.v[c] = lbl_(x[0]); b.fc[c] = WARNA.BIRU; b.fw[c] = 'bold'; q.v[c] = x[1]; q.nf[c] = '#,##0'; });
      blok.push(b, q);
    });
    var st = WARNA.ST[it.status];
    blok.forEach(function (r, k) {
      var akhir = k === blok.length - 1;
      var kunciSel = [[0, idx + 1], [1, it.kode], [2, it.brand], [3, it.spec], [C_ST - 1, it.statusTxt]];
      kunciSel.forEach(function (p) {
        var c = p[0]; r.v[c] = p[1]; if (c >= 1) r.nf[c] = '@';
        var bg = (c === C_ST - 1 && st) ? st[0] : z; r.bg[c] = bg;
        var tampak = (c === C_ST - 1 && st) ? st[1] : (c === 2 ? '#6B7280' : '#000000');
        r.fc[c] = akhir ? tampak : bg; r.fw[c] = c === 3 ? 'normal' : 'bold';
      });
      if (akhir) { r.v[4] = it.qtyPi; r.v[5] = it.qtyIn || ''; r.v[C_BAL - 1] = it.balance; [4, 5, C_BAL - 1].forEach(function (c) { r.nf[c] = '#,##0'; r.fw[c] = 'bold'; }); if (it.balance < 0) r.fc[C_BAL - 1] = '#B91C1C'; }
    });
    blok.forEach(function (r) { rows.push(r); });
    bori.push(mulai + 4); bawah.push(rows.length + 3);
  });
  var s = lembar_(ss, nama), total = rows.length, awal = 4;
  if (s.getMaxRows() < total + 4) s.insertRowsAfter(s.getMaxRows(), total + 4 - s.getMaxRows());
  if (s.getMaxColumns() < NC) s.insertColumnsAfter(s.getMaxColumns(), NC - s.getMaxColumns());
  s.getRange(1, 1, s.getMaxRows(), NC).setFontSize(10).setVerticalAlignment('middle');
  // judul
  s.getRange(1, 1, 1, NC).merge().setValue(CFG.JUDUL).setFontSize(20).setFontWeight('bold').setFontColor(WARNA.BIRU).setHorizontalAlignment('center');
  s.getRange(2, 1, 1, NC).merge().setValue(stamp).setFontSize(9).setFontColor('#6B7280').setHorizontalAlignment('right');
  s.setRowHeight(1, 32);
  // header
  var h = ['NO', 'NO.PI', 'BRAND', 'SPESIFICATION MATERIAL', 'QTY PI', 'QTY IN']; for (var i = 1; i <= NDATE; i++) h.push(judulTgl + (i === 1 ? ' DATE' : ' ' + i)); h.push('BALANCE', 'STATUS');
  s.getRange(3, 1, 1, NC).setValues([h]).setBackground(WARNA.BIRU).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center').setWrap(true);
  s.setRowHeight(3, 44);
  if (total) {
    var g = function (k) { return rows.map(function (r) { return r[k]; }); };
    var R = s.getRange(awal, 1, total, NC);
    R.setNumberFormats(g('nf'));          // format dulu (teks '@') supaya '20-Nov' tidak dianggap tanggal
    R.setValues(g('v')); R.setBackgrounds(g('bg')); R.setFontColors(g('fc')); R.setFontWeights(g('fw')); R.setHorizontalAlignments(g('ha'));
    // garis
    s.getRange(awal, C_DATE0, total, NDATE).setBorder(true, true, true, true, true, true, WARNA.GARIS, SpreadsheetApp.BorderStyle.SOLID);
    s.getRange(awal, 1, total, 6).setBorder(null, true, null, true, false, false, WARNA.GARIS, SpreadsheetApp.BorderStyle.SOLID);
    s.getRange(awal, C_BAL, total, 2).setBorder(null, true, null, true, false, false, WARNA.GARIS, SpreadsheetApp.BorderStyle.SOLID);
    s.getRangeList(bori.map(function (r) { return 'A' + r + ':R' + r; })).setBorder(true, null, null, null, null, null, WARNA.TEBAL, SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
    s.getRangeList(bawah.map(function (r) { return 'A' + r + ':R' + r; })).setBorder(null, null, true, null, null, null, WARNA.TEBAL, SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
    // tinggi baris: band 16, jumlah 18
    var tinggi = g('h'), i0 = 0;
    while (i0 < total) { var j = i0; while (j < total && tinggi[j] === tinggi[i0]) j++; s.setRowHeights(awal + i0, j - i0, tinggi[i0]); i0 = j; }
    s.getRange(3, 1, total + 1, NC).createFilter();
  }
  var w = [40, 120, 120, 190, 80, 80]; for (var d = 0; d < NDATE; d++) w.push(72); w.push(90, 140);
  w.forEach(function (px, i) { s.setColumnWidth(i + 1, px); });
  s.setFrozenRows(3); s.setFrozenColumns(4);
}
function bangunRinci_(ss, items) {
  var s = lembar_(ss, 'Data Rinci (Filter)');
  var h = ['NO.PI', 'BRAND', 'SPESIFIKASI MATERIAL', 'JENIS', 'TANGGAL', 'QTY', 'QTY PI', 'QTY IN (TOTAL)', 'BALANCE', 'STATUS'], out = [];
  items.forEach(function (it) {
    var b = [];
    it.keluar.forEach(function (x) { b.push(['KELUAR', x[0], x[1]]); });
    it.masuk.forEach(function (x) { b.push(['MASUK', x[0], x[1]]); });
    if (!b.length) b.push(['', '', '']);
    b.sort(function (a, c) { return String(a[1]).localeCompare(String(c[1])) || a[0].localeCompare(c[0]); });
    b.forEach(function (x) { out.push([it.kode, it.brand, it.spec, x[0], x[1] ? new Date(x[1] + 'T00:00:00') : '', x[2], it.qtyPi, it.qtyIn || 0, it.balance, it.statusTxt]); });
  });
  if (s.getMaxRows() < out.length + 1) s.insertRowsAfter(s.getMaxRows(), out.length + 1 - s.getMaxRows());
  s.getRange(1, 1, 1, h.length).setValues([h]).setBackground(WARNA.BIRU).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
  if (out.length) {
    var R = s.getRange(2, 1, out.length, h.length); R.setValues(out).setFontSize(10);
    s.getRange(2, 5, out.length, 1).setNumberFormat('dd-mmm-yyyy'); s.getRange(2, 6, out.length, 4).setNumberFormat('#,##0');
    s.getRange(1, 1, out.length + 1, h.length).createFilter();
  }
  [120, 140, 200, 80, 100, 90, 90, 110, 90, 150].forEach(function (px, i) { s.setColumnWidth(i + 1, px); });
  s.setFrozenRows(1);
}
