/**
 * Documents Management routes (the Documents Management tab's left side bar) — mounted on the Compliance v2 router by index.js. The
 * document index itself stays at /documents-index (index.js). Logic: lib/docCategories.js.
 *
 * Rights: everyone with the module sees the categories; adding one = master or admin (it becomes a category for every company and,
 * once documents are kept in it, a OneDrive folder). Auditors read only. Categories are never deleted (module rule).
 */

'use strict';

const U = require('./lib/util');
const AC = require('./lib/access');
const DC = require('./lib/docCategories');

function mount(router, h) {
  const { gate, wrap, audit, store } = h;
  const canAdd = req => !!(req.c2.actor.rights.master || req.c2.actor.rights.admin) && AC.canWrite(req.c2.actor);

  router.get('/docmgmt/categories', gate(), wrap(async (req, res) => {
    const doc = await store.read(DC.KEY(req.c2.sp), DC.EMPTY());
    res.json({ categories: DC.list(doc), can_add: canAdd(req) });
  }));

  router.post('/docmgmt/categories', gate(['master', 'admin']), wrap(async (req, res) => {
    if (!AC.canWrite(req.c2.actor)) throw U.httpError(403, 'Read-only (auditor) access');
    const { sp, actor } = req.c2;
    const out = await store.transaction(async t => {
      const doc = await t.get(DC.KEY(sp), DC.EMPTY());
      const c = DC.add(doc, req.body && req.body.name, actor);
      t.set(DC.KEY(sp), doc);
      await audit(t, req, { action: 'docmgmt_category_added', object_type: 'docmgmt_category', object_id: c.id, after: c, summary: `Documents Management: category "${c.name}" added` });
      return { category: DC.list(doc).find(x => x.id === c.id), categories: DC.list(doc) };
    });
    res.json(out);
  }));
}

module.exports = { mount };
