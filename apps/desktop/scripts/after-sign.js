const path = require('path');
const { execSync } = require('child_process');

/**
 * Ensures macOS app bundles are properly ad-hoc signed with the real bundle
 * identifier (`chat.orbit.desktop`) and sealed resources before creating the DMG.
 * Prevents Apple Silicon macOS from flagging the app as "damaged" when shared.
 */
exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  console.log(`[afterSign] Applying deep ad-hoc code signature to ${appPath}...`);
  execSync(`codesign --force --deep --sign - --identifier chat.orbit.desktop "${appPath}"`, {
    stdio: 'inherit',
  });
  execSync(`codesign --verify --deep --strict --verbose=2 "${appPath}"`, {
    stdio: 'inherit',
  });
};
