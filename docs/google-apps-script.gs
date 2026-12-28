/**
 * Wedding POV Camera — Zero-GCP Google Drive Upload Bridge (Google Apps Script)
 *
 * SETUP (takes ~2 minutes, works with any free personal @gmail.com Google Drive!):
 * 1. Go to https://script.google.com/ and click "New project".
 * 2. Replace all code in Code.gs with this file.
 * 3. Optional: Set ROOT_FOLDER_NAME and SHARED_SECRET below.
 * 4. Click "Deploy" -> "New deployment" -> Type: "Web app"
 *    - Execute as: "Me"
 *    - Who has access: "Anyone"
 * 5. Authorize Drive access when prompted, then copy the Web App URL (ends in /exec).
 * 6. Paste that URL into your Wedding Camera Admin Dashboard -> Google Drive Settings
 *    (or into GOOGLE_APPS_SCRIPT_URL in .env).
 */

var ROOT_FOLDER_NAME = 'Wedding POV Film Rolls';
var SHARED_SECRET = ''; // Optional: match GOOGLE_APPS_SCRIPT_SECRET if you set one

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents);

    if (SHARED_SECRET && payload.secret !== SHARED_SECRET) {
      return jsonResponse({ ok: false, error: 'Unauthorized secret' });
    }

    var rootFolderName = payload.rootFolderName || ROOT_FOLDER_NAME;
    var rootFolder = getOrCreateFolder(DriveApp.getRootFolder(), rootFolderName);

    var guestFolderName = sanitizeName(payload.guestFolderName || 'Wedding Guest');
    var guestFolder = getOrCreateFolder(rootFolder, guestFolderName);

    var fileName = sanitizeName(payload.filename || ('POV_' + Date.now() + '.jpg'));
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
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'Wedding POV Google Drive Bridge',
    status: 'ready',
  });
}

function getOrCreateFolder(parent, name) {
  var existing = parent.getFoldersByName(name);
  if (existing.hasNext()) {
    return existing.next();
  }
  return parent.createFolder(name);
}

function sanitizeName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').trim() || 'Untitled';
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
