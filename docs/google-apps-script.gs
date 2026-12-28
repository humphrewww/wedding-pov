/**
 * Wedding POV Camera — 100% Free Serverless Backend on Google Drive (Google Apps Script)
 *
 * Works in TWO ways:
 *   1. FULL SERVERLESS BACKEND for Firebase Hosting (Free Spark Plan — NO credit card needed!)
 *      Handles camera roll creation, strict 10-shot cap, photo uploads straight into per-guest
 *      Google Drive folders, Delayed Film Reveal lock/unlock, Couple Admin, and local PC pull!
 *   2. LEGACY DRIVE BRIDGE for the local Node/Express server (when no `action` field is sent).
 *
 * SETUP (~2 minutes, works with any free personal @gmail.com Google Drive):
 *   1. Open https://script.google.com/ -> click "New project".
 *   2. Replace ALL code in Code.gs with this file.
 *   3. Set ADMIN_PIN below (default '2026') and optional COUPLE_NAMES / ROOT_FOLDER_NAME.
 *   4. Click "Deploy" -> "New deployment" -> Type: "Web app"
 *      - Execute as: "Me"
 *      - Who has access: "Anyone"
 *   5. Authorize Google Drive access when prompted, then copy the Web App URL (ends in /exec).
 *   6. Put that URL in `.env.production` as `VITE_APPS_SCRIPT_URL=...` and deploy to Firebase Hosting!
 */

var DEFAULT_ADMIN_PIN = '2026';
var DEFAULT_COUPLE_NAMES = 'Andrei & Ysabel';
var DEFAULT_ROOT_FOLDER_NAME = 'Wedding POV Film Rolls';
var SHARED_SECRET = ''; // Optional: set if you want an extra secret token in requests
var DB_FILENAME = '_wedding-db.json';

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    var action = params.action || 'health';
    return handleAction(action, params);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err), status: 500 });
  }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '{}';
    var payload = JSON.parse(raw);

    if (SHARED_SECRET && payload.secret !== SHARED_SECRET) {
      return jsonResponse({ ok: false, error: 'Unauthorized secret', status: 401 });
    }

    // Backwards-compatible legacy Express server upload bridge (no `action` field)
    if (!payload.action) {
      return handleLegacyExpressUpload(payload);
    }

    return handleAction(payload.action, payload);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err), status: 500 });
  }
}

function handleAction(action, payload) {
  if (action === 'health') {
    var root = getOrCreateRootFolder();
    var db = readDb(root);
    return jsonResponse({
      ok: true,
      service: 'Wedding POV Serverless Backend (Google Drive)',
      driveMode: 'apps-script',
      stats: computeStats(db),
      folderUrl: root.getUrl(),
    });
  }

  if (action === 'event') {
    var rootEv = getOrCreateRootFolder();
    var dbEv = readDb(rootEv);
    return jsonResponse({
      ok: true,
      config: publicConfig(dbEv.config),
      stats: computeStats(dbEv),
      driveMode: 'apps-script',
      driveConfigured: true,
    });
  }

  if (action === 'initGuest') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var guest = getOrCreateGuestInDb(db, payload.guestId, payload.guestName);
      writeDb(root, db);
      var canPreview = Boolean(db.config.revealUnlocked || db.config.allowGuestPreviewBeforeReveal);
      var photos = getPhotosForGuest(db, guest.guestId).map(function (p) {
        return decoratePhoto(p, canPreview);
      });
      return jsonResponse({
        ok: true,
        guest: guest,
        photos: photos,
        canPreview: canPreview,
        driveMode: 'apps-script',
      });
    });
  }

  if (action === 'updateGuest') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var guest = db.guests[payload.guestId];
      if (!guest) {
        return jsonResponse({ ok: false, error: 'Guest film roll not found', status: 404 });
      }
      var nameChanged = false;
      if (typeof payload.guestName === 'string') {
        var trimmedName = payload.guestName.trim().slice(0, 60);
        if (trimmedName.length < 2) {
          return jsonResponse({
            ok: false,
            error: 'Please enter your name (at least 2 characters).',
            status: 400,
          });
        }
        guest.guestName = trimmedName;
        nameChanged = true;
        var displayName =
          guest.guestName || 'Guest #' + pad2(guest.rollNumber);
        for (var i = 0; i < db.photos.length; i++) {
          if (db.photos[i].guestId === guest.guestId) {
            db.photos[i].guestName = displayName;
          }
        }
      }
      if (typeof payload.guestNote === 'string') {
        guest.guestNote = payload.guestNote.trim().slice(0, 280);
      }
      if (typeof payload.completed === 'boolean') {
        guest.completed = payload.completed;
      }
      guest.updatedAt = new Date().toISOString();

      // Rename guest subfolder in Google Drive if already created
      if (nameChanged && guest.driveSubfolderId) {
        try {
          DriveApp.getFolderById(guest.driveSubfolderId).setName(
            formatDriveSubfolderName(guest.rollNumber, guest.guestName)
          );
        } catch (_renameErr) {
          // ignore if folder moved/deleted
        }
      }

      writeDb(root, db);
      return jsonResponse({ ok: true, guest: guest });
    });
  }

  if (action === 'uploadPhoto') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var guest = getOrCreateGuestInDb(db, payload.guestId, payload.guestName);

      // Idempotent retry check (prevents duplicate shots on spotty venue Wi-Fi)
      if (payload.clientShotId) {
        for (var i = 0; i < db.photos.length; i++) {
          if (
            db.photos[i].guestId === guest.guestId &&
            db.photos[i].clientShotId === payload.clientShotId
          ) {
            var canPrevDup = Boolean(
              db.config.revealUnlocked || db.config.allowGuestPreviewBeforeReveal
            );
            return jsonResponse({
              ok: true,
              photo: decoratePhoto(db.photos[i], canPrevDup),
              guest: guest,
              duplicate: true,
              driveMode: 'apps-script',
            });
          }
        }
      }

      if (!guest.guestName || String(guest.guestName).trim().length < 2) {
        return jsonResponse({
          ok: false,
          error: 'Please enter your name before capturing photos.',
          status: 400,
        });
      }

      if (guest.shotCount >= guest.maxShots) {
        return jsonResponse({
          ok: false,
          error: 'Film roll full (' + guest.maxShots + '/' + guest.maxShots + ' shots used).',
          status: 409,
        });
      }

      if (!payload.base64Data) {
        return jsonResponse({ ok: false, error: 'Missing photo data', status: 400 });
      }

      var shotNumber = guest.shotCount + 1;
      var photoId = 'pov_' + Date.now().toString(36) + '_' + randomHex(6);
      var mimeType = payload.mimeType || 'image/jpeg';
      var ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
      var filename = 'POV_' + pad2(shotNumber) + '_' + photoId + '.' + ext;

      var guestFolder = getOrCreateGuestFolder(root, guest);
      var bytes = Utilities.base64Decode(payload.base64Data);
      var blob = Utilities.newBlob(bytes, mimeType, filename);
      var file = guestFolder.createFile(blob);

      var filmStyle =
        payload.filmStyle === 'bw' || payload.filmStyle === 'natural'
          ? payload.filmStyle
          : 'kodak';
      var displayName = guest.guestName || 'Guest #' + pad2(guest.rollNumber);
      var now = new Date().toISOString();

      file.setDescription(
        [
          'Guest POV: ' + displayName + ' (Roll #' + pad2(guest.rollNumber) + ')',
          'Exposure: ' + shotNumber + '/' + guest.maxShots,
          'Film Stock: ' + filmStyle,
          guest.guestNote ? 'Guestbook Note: ' + guest.guestNote : '',
          'Captured: ' + (payload.capturedAt || now),
        ]
          .filter(Boolean)
          .join('\n')
      );

      // Share file publicly ONLY if Reveal is unlocked (or guest preview is enabled)
      if (db.config.revealUnlocked || db.config.allowGuestPreviewBeforeReveal) {
        try {
          file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        } catch (_shareErr) {
          // ignore Workspace sharing restrictions; photoData fallback handles it
        }
      }

      var photo = {
        id: photoId,
        guestId: guest.guestId,
        rollNumber: guest.rollNumber,
        guestName: displayName,
        shotNumber: shotNumber,
        filmStyle: filmStyle,
        caption: String(payload.caption || '').trim().slice(0, 180),
        filename: filename,
        relativePath: formatDriveSubfolderName(guest.rollNumber, guest.guestName) + '/' + filename,
        url: '',
        mimeType: mimeType,
        sizeBytes: bytes.length,
        width: payload.width ? Number(payload.width) : undefined,
        height: payload.height ? Number(payload.height) : undefined,
        capturedAt: payload.capturedAt || now,
        uploadedAt: now,
        driveStatus: 'synced',
        driveFileId: file.getId(),
        driveWebViewLink: file.getUrl(),
        clientShotId: payload.clientShotId || undefined,
      };

      db.photos.push(photo);
      guest.shotCount = shotNumber;
      if (guest.shotCount >= guest.maxShots) {
        guest.completed = true;
      }
      guest.updatedAt = now;
      writeDb(root, db);

      var canPreview = Boolean(db.config.revealUnlocked || db.config.allowGuestPreviewBeforeReveal);
      return jsonResponse({
        ok: true,
        photo: decoratePhoto(photo, canPreview),
        guest: guest,
        duplicate: false,
        driveMode: 'apps-script',
      });
    });
  }

  if (action === 'gallery') {
    var rootGal = getOrCreateRootFolder();
    var dbGal = readDb(rootGal);
    var isAdminGal = isValidAdminAuth(payload.token || payload.pin);
    var unlocked = Boolean(dbGal.config.revealUnlocked || isAdminGal);
    var stats = computeStats(dbGal);

    if (!unlocked) {
      return jsonResponse({
        ok: true,
        revealUnlocked: false,
        revealMessage: dbGal.config.revealMessage,
        coupleNames: dbGal.config.coupleNames,
        eventDate: dbGal.config.eventDate,
        stats: stats,
        rolls: [],
        photos: [],
      });
    }

    var allPhotos = dbGal.photos
      .slice()
      .sort(function (a, b) {
        return String(b.uploadedAt).localeCompare(String(a.uploadedAt));
      })
      .map(function (p) {
        return decoratePhoto(p, true);
      });

    var byGuest = {};
    for (var j = 0; j < allPhotos.length; j++) {
      var gid = allPhotos[j].guestId;
      if (!byGuest[gid]) byGuest[gid] = [];
      byGuest[gid].push(allPhotos[j]);
    }

    var rolls = [];
    var guestKeys = Object.keys(dbGal.guests);
    for (var k = 0; k < guestKeys.length; k++) {
      var g = dbGal.guests[guestKeys[k]];
      if (g.shotCount > 0) {
        var gPhotos = (byGuest[g.guestId] || []).sort(function (a, b) {
          return a.shotNumber - b.shotNumber;
        });
        rolls.push(
          assignObj(g, {
            photos: gPhotos,
          })
        );
      }
    }
    rolls.sort(function (a, b) {
      return b.rollNumber - a.rollNumber;
    });

    return jsonResponse({
      ok: true,
      revealUnlocked: Boolean(dbGal.config.revealUnlocked),
      revealMessage: dbGal.config.revealMessage,
      coupleNames: dbGal.config.coupleNames,
      eventDate: dbGal.config.eventDate,
      stats: stats,
      rolls: rolls,
      photos: allPhotos,
    });
  }

  // Serve base64 image data (used for Private Couple Archive while locked, image fallback, and local PC sync script!)
  if (action === 'photoData') {
    var rootImg = getOrCreateRootFolder();
    var dbImg = readDb(rootImg);
    var isAdminImg = isValidAdminAuth(payload.token || payload.pin);
    var targetPhoto = null;
    for (var pIdx = 0; pIdx < dbImg.photos.length; pIdx++) {
      if (dbImg.photos[pIdx].id === payload.photoId) {
        targetPhoto = dbImg.photos[pIdx];
        break;
      }
    }
    if (!targetPhoto || !targetPhoto.driveFileId) {
      return jsonResponse({ ok: false, error: 'Photo not found', status: 404 });
    }
    var ownerAllowed =
      dbImg.config.allowGuestPreviewBeforeReveal && payload.guestId === targetPhoto.guestId;
    if (!dbImg.config.revealUnlocked && !isAdminImg && !ownerAllowed) {
      return jsonResponse({ ok: false, error: 'Film Reveal is locked', status: 403 });
    }
    var driveFile = DriveApp.getFileById(targetPhoto.driveFileId);
    var fileBlob = driveFile.getBlob();
    var b64 = Utilities.base64Encode(fileBlob.getBytes());
    var ct = fileBlob.getContentType() || targetPhoto.mimeType || 'image/jpeg';
    return jsonResponse({
      ok: true,
      photoId: targetPhoto.id,
      filename: targetPhoto.filename,
      mimeType: ct,
      base64Data: b64,
      dataUrl: 'data:' + ct + ';base64,' + b64,
    });
  }

  // ============================
  // COUPLE ADMIN ACTIONS
  // ============================

  if (action === 'adminLogin') {
    var pin = String(payload.pin || '').trim();
    if (!pin || !isValidAdminAuth(pin)) {
      return jsonResponse({ ok: false, error: 'Incorrect Couple PIN', status: 401 });
    }
    return jsonResponse({
      ok: true,
      token: issueAdminToken(),
    });
  }

  if (!isValidAdminAuth(payload.token || payload.pin)) {
    return jsonResponse({ ok: false, error: 'Couple admin PIN required', status: 401 });
  }

  if (action === 'adminOverview') {
    var rootAdm = getOrCreateRootFolder();
    var dbAdm = readDb(rootAdm);
    dbAdm.config.driveFolderId = rootAdm.getId();
    dbAdm.config.driveFolderUrl = rootAdm.getUrl();

    var guestsArr = Object.keys(dbAdm.guests)
      .map(function (id) {
        return dbAdm.guests[id];
      })
      .sort(function (a, b) {
        return b.rollNumber - a.rollNumber;
      });

    var photosArr = dbAdm.photos
      .slice()
      .sort(function (a, b) {
        return String(b.uploadedAt).localeCompare(String(a.uploadedAt));
      })
      .map(function (p) {
        return decoratePhoto(p, true);
      });

    return jsonResponse({
      ok: true,
      config: dbAdm.config,
      stats: computeStats(dbAdm),
      drive: buildDriveSummary(dbAdm, rootAdm),
      guests: guestsArr,
      photos: photosArr,
      suggestedBaseUrl: dbAdm.config.publicBaseUrl || '',
      lanUrls: [],
    });
  }

  if (action === 'adminUpdateConfig') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var patch = payload.patch || {};
      var prevReveal = Boolean(db.config.revealUnlocked);

      var allowedStrings = [
        'coupleNames',
        'eventDate',
        'eventSubtitle',
        'revealMessage',
        'defaultFilmStyle',
        'publicBaseUrl',
        'driveFolderName',
      ];
      for (var s = 0; s < allowedStrings.length; s++) {
        var key = allowedStrings[s];
        if (typeof patch[key] === 'string') {
          db.config[key] = patch[key].trim();
        }
      }
      if (typeof patch.maxShotsPerGuest === 'number') {
        var clamped = Math.max(1, Math.min(50, Math.round(patch.maxShotsPerGuest)));
        db.config.maxShotsPerGuest = clamped;
        var gIds = Object.keys(db.guests);
        for (var gi = 0; gi < gIds.length; gi++) {
          var gObj = db.guests[gIds[gi]];
          if (!gObj.completed) {
            gObj.maxShots = Math.max(gObj.shotCount, clamped);
          }
        }
      }
      if (typeof patch.revealUnlocked === 'boolean') {
        db.config.revealUnlocked = patch.revealUnlocked;
      }
      if (typeof patch.allowGuestPreviewBeforeReveal === 'boolean') {
        db.config.allowGuestPreviewBeforeReveal = patch.allowGuestPreviewBeforeReveal;
      }
      if (typeof patch.dateStampEnabled === 'boolean') {
        db.config.dateStampEnabled = patch.dateStampEnabled;
      }

      db.config.driveFolderId = root.getId();
      db.config.driveFolderUrl = root.getUrl();
      db.config.updatedAt = new Date().toISOString();

      // Update Google Drive sharing permissions whenever Film Reveal flips!
      if (prevReveal !== Boolean(db.config.revealUnlocked)) {
        syncPhotoSharingPermissions(db, Boolean(db.config.revealUnlocked));
      }

      writeDb(root, db);
      return jsonResponse({
        ok: true,
        config: db.config,
        drive: buildDriveSummary(db, root),
      });
    });
  }

  if (action === 'adminDeletePhoto') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var idx = -1;
      for (var i = 0; i < db.photos.length; i++) {
        if (db.photos[i].id === payload.photoId) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        return jsonResponse({ ok: false, error: 'Photo not found', status: 404 });
      }
      var removed = db.photos.splice(idx, 1)[0];
      if (removed.driveFileId) {
        try {
          DriveApp.getFileById(removed.driveFileId).setTrashed(true);
        } catch (_delErr) {
          // ignore
        }
      }
      if (payload.refundShot && db.guests[removed.guestId]) {
        var g = db.guests[removed.guestId];
        g.shotCount = Math.max(0, g.shotCount - 1);
        g.completed = g.shotCount >= g.maxShots;
        g.updatedAt = new Date().toISOString();
      }
      writeDb(root, db);
      return jsonResponse({ ok: true, stats: computeStats(db) });
    });
  }

  if (action === 'adminResetGuest') {
    return withLock(function () {
      var root = getOrCreateRootFolder();
      var db = readDb(root);
      var guest = db.guests[payload.guestId];
      if (!guest) {
        return jsonResponse({ ok: false, error: 'Guest not found', status: 404 });
      }
      var kept = [];
      for (var i = 0; i < db.photos.length; i++) {
        if (db.photos[i].guestId === guest.guestId) {
          if (db.photos[i].driveFileId) {
            try {
              DriveApp.getFileById(db.photos[i].driveFileId).setTrashed(true);
            } catch (_e) {
              // ignore
            }
          }
        } else {
          kept.push(db.photos[i]);
        }
      }
      db.photos = kept;
      guest.shotCount = 0;
      guest.completed = false;
      guest.maxShots = db.config.maxShotsPerGuest;
      guest.updatedAt = new Date().toISOString();
      writeDb(root, db);
      return jsonResponse({ ok: true, guest: guest, stats: computeStats(db) });
    });
  }

  if (action === 'adminSyncDrive') {
    var rootSync = getOrCreateRootFolder();
    var dbSync = readDb(rootSync);
    if (dbSync.config.revealUnlocked) {
      syncPhotoSharingPermissions(dbSync, true);
    }
    return jsonResponse({
      ok: true,
      attempted: 0,
      synced: 0,
      failed: 0,
      mode: 'apps-script',
      drive: buildDriveSummary(dbSync, rootSync),
    });
  }

  return jsonResponse({ ok: false, error: 'Unknown action: ' + action, status: 400 });
}

// ============================================================
// LEGACY BRIDGE (when Express local server uploads to Drive)
// ============================================================

function handleLegacyExpressUpload(payload) {
  var rootFolderName = payload.rootFolderName || DEFAULT_ROOT_FOLDER_NAME;
  var rootFolder = getOrCreateChildFolder(DriveApp.getRootFolder(), rootFolderName);
  var guestFolderName = sanitizeName(payload.guestFolderName || 'Wedding Guest');
  var guestFolder = getOrCreateChildFolder(rootFolder, guestFolderName);
  var fileName = sanitizeName(payload.filename || 'POV_' + Date.now() + '.jpg');
  var mimeType = payload.mimeType || 'image/jpeg';
  var bytes = Utilities.base64Decode(payload.base64Data);
  var blob = Utilities.newBlob(bytes, mimeType, fileName);
  var file = guestFolder.createFile(blob);
  if (payload.description) {
    file.setDescription(payload.description);
  }
  return jsonResponse({
    ok: true,
    fileId: file.getId(),
    webViewLink: file.getUrl(),
    guestFolderId: guestFolder.getId(),
    rootFolderId: rootFolder.getId(),
    rootFolderUrl: rootFolder.getUrl(),
  });
}

// ============================================================
// HELPERS
// ============================================================

function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function getAdminPin() {
  var props = PropertiesService.getScriptProperties();
  return (props.getProperty('ADMIN_PIN') || DEFAULT_ADMIN_PIN).trim();
}

function issueAdminToken() {
  var pin = getAdminPin();
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    'wedding-pov-gas:' + pin
  );
  var hex = bytes
    .map(function (b) {
      var v = (b < 0 ? b + 256 : b).toString(16);
      return v.length === 1 ? '0' + v : v;
    })
    .join('');
  return 'gas_' + hex.slice(0, 32);
}

function isValidAdminAuth(tokenOrPin) {
  if (!tokenOrPin) return false;
  var s = String(tokenOrPin).trim();
  return s === getAdminPin() || s === issueAdminToken();
}

function getOrCreateRootFolder() {
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('ROOT_FOLDER_ID');
  if (savedId) {
    try {
      var existing = DriveApp.getFolderById(savedId);
      if (!existing.isTrashed()) return existing;
    } catch (_e) {
      // recreate below
    }
  }
  var folder = getOrCreateChildFolder(DriveApp.getRootFolder(), DEFAULT_ROOT_FOLDER_NAME);
  props.setProperty('ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function getOrCreateGuestFolder(rootFolder, guest) {
  if (guest.driveSubfolderId) {
    try {
      var existing = DriveApp.getFolderById(guest.driveSubfolderId);
      if (!existing.isTrashed()) return existing;
    } catch (_e) {
      // recreate below
    }
  }
  var name = formatDriveSubfolderName(guest.rollNumber, guest.guestName);
  var folder = getOrCreateChildFolder(rootFolder, name);
  guest.driveSubfolderId = folder.getId();
  return folder;
}

function defaultDb(rootFolder) {
  var now = new Date().toISOString();
  return {
    config: {
      coupleNames: DEFAULT_COUPLE_NAMES,
      eventDate: now.slice(0, 10),
      eventSubtitle: 'Capture our wedding through your eyes',
      maxShotsPerGuest: 10,
      revealUnlocked: false,
      revealMessage:
        'Our disposable film rolls are developing in the darkroom. Check back tomorrow morning when we unlock the Wedding POV Gallery!',
      allowGuestPreviewBeforeReveal: false,
      defaultFilmStyle: 'kodak',
      dateStampEnabled: true,
      publicBaseUrl: '',
      driveFolderName: rootFolder.getName(),
      driveFolderId: rootFolder.getId(),
      driveFolderUrl: rootFolder.getUrl(),
      appsScriptUrl: '',
      appsScriptSecretConfigured: Boolean(SHARED_SECRET),
      createdAt: now,
      updatedAt: now,
    },
    nextRollNumber: 1,
    guests: {},
    photos: [],
  };
}

function getDbFile(rootFolder) {
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('DB_FILE_ID');
  if (savedId) {
    try {
      var f = DriveApp.getFileById(savedId);
      if (!f.isTrashed()) return f;
    } catch (_e) {
      // fallback to name search
    }
  }
  var files = rootFolder.getFilesByName(DB_FILENAME);
  if (files.hasNext()) {
    var found = files.next();
    props.setProperty('DB_FILE_ID', found.getId());
    return found;
  }
  return null;
}

function readDb(rootFolder) {
  var file = getDbFile(rootFolder);
  if (!file) {
    return defaultDb(rootFolder);
  }
  try {
    var parsed = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
    var base = defaultDb(rootFolder);
    parsed.config = assignObj(base.config, parsed.config || {});
    parsed.config.driveFolderId = rootFolder.getId();
    parsed.config.driveFolderUrl = rootFolder.getUrl();
    if (!parsed.guests) parsed.guests = {};
    if (!parsed.photos) parsed.photos = [];
    if (!parsed.nextRollNumber) parsed.nextRollNumber = 1;
    return parsed;
  } catch (_e) {
    return defaultDb(rootFolder);
  }
}

function writeDb(rootFolder, db) {
  var json = JSON.stringify(db, null, 2);
  var file = getDbFile(rootFolder);
  if (file) {
    file.setContent(json);
  } else {
    var created = rootFolder.createFile(DB_FILENAME, json, MimeType.PLAIN_TEXT);
    PropertiesService.getScriptProperties().setProperty('DB_FILE_ID', created.getId());
  }
}

function getOrCreateGuestInDb(db, guestId, guestName) {
  var cleanId =
    guestId && /^[a-zA-Z0-9_-]{8,64}$/.test(String(guestId))
      ? String(guestId)
      : 'gst_' + randomHex(18);
  if (db.guests[cleanId]) {
    if (guestName && String(guestName).trim() && !db.guests[cleanId].guestName) {
      db.guests[cleanId].guestName = String(guestName).trim().slice(0, 60);
      db.guests[cleanId].updatedAt = new Date().toISOString();
    }
    return db.guests[cleanId];
  }
  var now = new Date().toISOString();
  var rollNumber = db.nextRollNumber++;
  var guest = {
    guestId: cleanId,
    rollNumber: rollNumber,
    guestName: guestName ? String(guestName).trim().slice(0, 60) : '',
    guestNote: '',
    shotCount: 0,
    maxShots: db.config.maxShotsPerGuest || 10,
    completed: false,
    createdAt: now,
    updatedAt: now,
  };
  db.guests[cleanId] = guest;
  return guest;
}

function getPhotosForGuest(db, guestId) {
  return db.photos
    .filter(function (p) {
      return p.guestId === guestId;
    })
    .sort(function (a, b) {
      return a.shotNumber - b.shotNumber;
    });
}

function decoratePhoto(photo, includeUrl) {
  var url = '';
  if (includeUrl && photo.driveFileId) {
    url = 'https://drive.google.com/thumbnail?id=' + photo.driveFileId + '&sz=w1600';
  }
  return assignObj(photo, { url: url });
}

function syncPhotoSharingPermissions(db, isPublic) {
  var access = isPublic ? DriveApp.Access.ANYONE_WITH_LINK : DriveApp.Access.PRIVATE;
  var perm = isPublic ? DriveApp.Permission.VIEW : DriveApp.Permission.NONE;
  for (var i = 0; i < db.photos.length; i++) {
    var fid = db.photos[i].driveFileId;
    if (!fid) continue;
    try {
      DriveApp.getFileById(fid).setSharing(access, perm);
    } catch (_e) {
      // ignore individual permission errors
    }
  }
}

function computeStats(db) {
  var keys = Object.keys(db.guests);
  var totalGuests = 0;
  var completedRolls = 0;
  for (var i = 0; i < keys.length; i++) {
    var g = db.guests[keys[i]];
    if (g.shotCount > 0) totalGuests++;
    if (g.completed || g.shotCount >= g.maxShots) completedRolls++;
  }
  return {
    totalPhotos: db.photos.length,
    totalGuests: totalGuests,
    completedRolls: completedRolls,
  };
}

function buildDriveSummary(db, rootFolder) {
  return {
    mode: 'apps-script',
    configured: true,
    label: 'Google Drive (Serverless Apps Script Connected)',
    folderId: rootFolder.getId(),
    folderUrl: rootFolder.getUrl(),
    oauthAvailable: false,
    oauthConnected: false,
    appsScriptConfigured: true,
    serviceAccountConfigured: false,
    syncedCount: db.photos.length,
    pendingCount: 0,
    errorCount: 0,
    totalPhotos: db.photos.length,
  };
}

function publicConfig(cfg) {
  return {
    coupleNames: cfg.coupleNames,
    eventDate: cfg.eventDate,
    eventSubtitle: cfg.eventSubtitle,
    maxShotsPerGuest: cfg.maxShotsPerGuest,
    revealUnlocked: cfg.revealUnlocked,
    revealMessage: cfg.revealMessage,
    allowGuestPreviewBeforeReveal: cfg.allowGuestPreviewBeforeReveal,
    defaultFilmStyle: cfg.defaultFilmStyle,
    dateStampEnabled: cfg.dateStampEnabled,
  };
}

function getOrCreateChildFolder(parent, name) {
  var existing = parent.getFoldersByName(name);
  if (existing.hasNext()) return existing.next();
  return parent.createFolder(name);
}

function formatDriveSubfolderName(rollNumber, guestName) {
  var padded = pad2(rollNumber);
  var clean = sanitizeName(guestName || 'Guest #' + padded);
  return 'Roll ' + padded + ' - ' + clean;
}

function sanitizeName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').trim() || 'Untitled';
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function randomHex(len) {
  var chars = '0123456789abcdef';
  var out = '';
  for (var i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * 16));
  }
  return out;
}

function assignObj(base, patch) {
  var out = {};
  var k1 = Object.keys(base || {});
  for (var i = 0; i < k1.length; i++) out[k1[i]] = base[k1[i]];
  var k2 = Object.keys(patch || {});
  for (var j = 0; j < k2.length; j++) out[k2[j]] = patch[k2[j]];
  return out;
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
