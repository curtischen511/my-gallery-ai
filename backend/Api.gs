/**
 * Web App 入口（JSON API）
 *
 * 前端以 POST、Content-Type: text/plain 送出（避免 CORS 預檢）：
 *   { action, token, payload }
 * 回應：{ ok: true, data } 或 { ok: false, error: { code, message } }
 */

const ROUTES = {
  'home': p => home_(),
  'sync': p => sync_(p),
  'list': p => list_(p),
  'facets': p => facets_(),
  'get': p => get_(p),
  'update': p => update_(p),
  'delete': p => delete_(p),
  'restore': p => restore_(p),
  'purge': p => purge_(p),
  'trash': p => trash_(),
  'setCover': p => setCover_(p),
  'thumbs': p => thumbs_(p),
  'original': p => original_(p),
  'preview': p => preview_(p),
  'preview.missing': p => previewMissing_(),
  'preview.build': p => previewBuild_(p),
  'upload.begin': (p, u) => uploadBegin_(p, u),
  'upload.chunk': p => uploadChunk_(p),
  'upload.status': p => uploadStatus_(p),
  'upload.finish': p => uploadFinish_(p),
  'backup.create': p => withLock_(() => backupCreate_('manual')),
  'backup.list': p => backupList_(),
  'backup.restore': p => backupRestore_(p),
  'ai.status': p => aiStatus_(),
  'ai.setKey': p => aiSetKey_(p),
  'ai.analyze': p => aiAnalyze_(p),
  'ai.diagnose': p => aiDiagnose_(),
  'restaurants': p => restaurants_(p),
  'restaurant.items': p => restaurantItems_(p),
  'restaurant.rename': p => restaurantRename_(p),
  'restaurant.setCover': p => restaurantSetCover_(p),
  'group.items': p => groupItems_(p),
  'group.merge': p => groupMerge_(p),
  'group.ungroup': p => groupUngroup_(p),
  'group.rename': p => groupRename_(p),
  'place.lookup': p => placeLookup_(p),
  'group.setCover': p => groupSetCover_(p),
  'group.suggestName': p => groupSuggestName_(p),
  'groups.list': p => groupsList_(),
  'items.delete': p => itemsDelete_(p),
  'items.move': p => itemsMove_(p),
  'ai.title': p => aiTitle_(p),
  'ai.untitled': p => aiUntitled_(p),
  'settings.get': (p, u) => ({
    email: u.email, version: APP.VERSION, aiEnabled: getSetting_('ai_enabled', 'FALSE') === 'TRUE',
    driveFolderUrl: 'https://drive.google.com/drive/folders/' + props_().getProperty('ROOT_ID'),
    dbUrl: 'https://docs.google.com/spreadsheets/d/' + props_().getProperty('DB_ID'),
  }),
};

function doGet() {
  return json_({ ok: true, data: { app: APP.NAME, version: APP.VERSION } });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: { code: 'BAD_REQUEST', message: 'JSON 格式錯誤' } });
  }
  try {
    const action = String(req.action || '');
    if (action === 'ping') return json_({ ok: true, data: { pong: true, version: APP.VERSION } });
    if (action === 'auth.login') {
      ensureSetup_(false);
      return json_({ ok: true, data: authLogin_(req.idToken, req.device) });
    }
    if (action === 'auth.logout') return json_({ ok: true, data: authLogout_(req) });

    ensureSetup_(false);
    const user = requireAuth_(req);
    const fn = ROUTES[action];
    if (!fn) throw apiError_('NOT_FOUND', '未知的操作：' + action);
    return json_({ ok: true, data: fn(req.payload || {}, user) });
  } catch (err) {
    const out = { ok: false, error: { code: err.code || 'SERVER_ERROR', message: err.message || String(err) } };
    if (err.extra) out.error.extra = err.extra;
    if (!err.code) console.error(err && err.stack || err);
    return json_(out);
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
