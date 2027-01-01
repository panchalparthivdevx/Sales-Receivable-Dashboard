/**
 * A fake Zoho Books organisation for Payment Request tests, with the same reader interface as server/gstr2b/lib/zohoRead.js
 * (get, list, listBranches, errText). Field names follow a live DevX PO, bill list row and vendor payment (read 1 Jan 2027).
 * All names, numbers and amounts are SYNTHETIC; the two POs reproduce the requirement's worked example.
 */

'use strict';

const H = require('./helpers');

function create() {
  const z = { calls: [], fail: false };
  z.branches = [{ id: 'br1', name: 'Ahmedabad HQ', gstin: H.REC, active: true }, { id: 'br2', name: 'Surat Site', gstin: H.REC, active: true }];
  z.contacts = [
    { contact_id: 'v1', contact_name: 'Alpha Electricals', gst_no: H.G_ALPHA, cf_vendor_category: 'Project Vendors', status: 'active' },
    { contact_id: 'v2', contact_name: 'Beta Traders', gst_no: H.G_BETA, cf_vendor_category: '', status: 'active' },
    { contact_id: 'v3', contact_name: 'Dup Supplies', gst_no: H.G_DUP, cf_vendor_category: 'Recurring Vendors', status: 'active' },
    { contact_id: 'v4', contact_name: 'Dup Supplies (old)', gst_no: H.G_DUP, cf_vendor_category: 'Recurring Vendors', status: 'active' },
    { contact_id: 'v5', contact_name: 'No GSTIN Vendor', gst_no: '', cf_vendor_category: 'Consultants Vendors', status: 'active' },
  ];
  const proj = (id, name) => ({ cf_project_test: name, cf_project_test_unformatted: id, cf_project: name });
  const po = (o) => ({
    purchaseorder_id: o.id, purchaseorder_number: o.no, date: o.date || '2026-10-01', status: o.status, vendor_id: o.vendor || 'v1', vendor_name: 'Alpha Electricals',
    branch_id: o.branch || 'br1', branch_name: o.branch === 'br2' ? 'Surat Site' : 'Ahmedabad HQ', total: o.total, sub_total: o.sub, tax_total: o.tax,
    last_modified_time: o.lmt || '2026-12-01T10:00:00+0530', fcy_total_advance_unused: o.advUnused || 0, ...proj(o.projectId || '1714000000001', o.project || 'Stalwart Phase 2'),
    line_items: o.lines || [{ line_item_id: `${o.id}-l1`, item_total: o.sub, tds_tax_amount: 0, line_item_taxes: [] }], bills: o.bills || [],
  });
  z.pos = [
    po({ id: 'po1', no: 'PO-001', total: 1180000, sub: 1000000, tax: 180000, status: 'partially_billed', bills: [{ bill_id: 'bl1', bill_number: 'ALP/1', status: 'paid', date: '2026-10-20', total: 490000, balance: 0 }] }),
    po({ id: 'po2', no: 'PO-002', total: 590000, sub: 500000, tax: 90000, status: 'open' }),
    po({ id: 'po3', no: 'PO-003', total: 100000, sub: 84746, tax: 15254, status: 'draft' }),
    po({ id: 'po4', no: 'PO-004', total: 200000, sub: 169492, tax: 30508, status: 'cancelled' }),
    po({ id: 'po5', no: 'PO-005', total: 300000, sub: 254237, tax: 45763, status: 'open', branch: 'br2', projectId: '1714000000002', project: 'Surat Fitout' }),
    po({ id: 'po6', no: 'PO-006', total: 118000, sub: 100000, tax: 18000, status: 'pending_approval' }),
  ];
  z.bills = [{ bill_id: 'bl1', bill_number: 'ALP/1', vendor_id: 'v1', status: 'paid', total: 490000, balance: 0, tds_total: 10000, reference_number: 'PO-001', date: '2026-10-20' }];
  z.payments = [{ payment_id: 'vp1', payment_number: 'VP/1', vendor_id: 'v1', date: '2026-10-05', amount: 200000, balance: 200000, status: 'paid', cf_purchase_order_no: 'PO-002', cf_purchase_order_no_unformatted: 'po2', purchaseorder_number: '' }];
  z.billDetails = {};

  const lmtMs = v => Date.parse(String(v).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  const listRow = p => { const { line_items, bills, sub_total, tax_total, ...rest } = p; return rest; };   // list rows carry no lines / bills / sub_total
  function rows(path, params) {
    if (path === '/purchaseorders') {
      let r = z.pos.map(listRow);
      if (params.vendor_id) r = r.filter(x => x.vendor_id === params.vendor_id);
      if (params.last_modified_time) { const t = lmtMs(params.last_modified_time.replace('+0000', '+00:00').replace(/\+00:00$/, 'Z')); r = r.filter(x => lmtMs(x.last_modified_time) >= t); }
      return r;
    }
    if (path === '/bills') return z.bills.filter(b => !params.vendor_id || b.vendor_id === params.vendor_id);
    if (path === '/vendorpayments') return z.payments.filter(p => !params.vendor_id || p.vendor_id === params.vendor_id);
    if (path === '/contacts') return z.contacts;
    throw Object.assign(new Error(`fake Zoho: no list ${path}`), { response: { status: 404, data: { code: 1002 } } });
  }
  const KEY = { '/purchaseorders': 'purchaseorders', '/bills': 'bills', '/vendorpayments': 'vendorpayments', '/contacts': 'contacts' };

  z.get = async (org, path, params = {}) => {
    z.calls.push({ path, params });
    // z.hold = { path, n }: calls to that path wait until n of them have arrived, then all answer together (two submissions that truly overlap)
    if (z.hold && path === z.hold.path) await new Promise(res => { (z.hold.waiting = z.hold.waiting || []).push(res); if (z.hold.waiting.length >= z.hold.n) z.hold.waiting.splice(0).forEach(f => f()); });
    if (z.fail) throw Object.assign(new Error('Zoho is down (fake)'), { response: { status: 503, data: {} } });
    if (org !== H.ORG) throw new Error(`fake Zoho: wrong organisation ${org}`);
    let m;
    if ((m = path.match(/^\/purchaseorders\/(\w+)$/))) { const p = z.pos.find(x => x.purchaseorder_id === m[1]); if (!p) throw Object.assign(new Error('not found'), { response: { status: 404, data: { code: 1002 } } }); return { purchaseorder: JSON.parse(JSON.stringify(p)) }; }
    if ((m = path.match(/^\/bills\/(\w+)$/))) { const b = z.billDetails[m[1]]; if (!b) throw Object.assign(new Error('not found'), { response: { status: 404, data: { code: 1002 } } }); return { bill: b }; }
    const all = rows(path, params);
    const per = params.per_page || 200, page = params.page || 1;
    return { [KEY[path]]: all.slice((page - 1) * per, page * per), page_context: { page, per_page: per, has_more_page: page * per < all.length } };
  };
  z.list = async (org, path, key, params = {}, { maxPages = 60 } = {}) => {
    const out = [];
    for (let page = 1; page <= maxPages; page++) {
      const d = await z.get(org, path, { ...params, page, per_page: 200 });
      out.push(...(d[key] || []));
      if (!d.page_context.has_more_page) return { rows: out, pages: page, complete: true };
    }
    throw new Error('too many pages');
  };
  z.listBranches = async org => { z.calls.push({ path: '/branches' }); if (z.fail) throw new Error('Zoho is down (fake)'); if (org !== H.ORG) throw new Error('wrong org'); return z.branches; };
  z.errText = e => e.message;
  z.paths = () => z.calls.map(c => c.path);
  return z;
}

module.exports = { create };
