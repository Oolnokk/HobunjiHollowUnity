// Compatibility loader: persistence core + default save/load UX flow.
// Kept at the historical path so existing pages do not need to change script order.
document.write('<style>#localSaveStartupGate{font-family:"KhymeryyanRomanLetters+Numbers","DM Mono",ui-monospace,monospace!important}</style>');
document.write('<link rel="stylesheet" href="folder-save-primary.css?v=20260914a">');
document.write('<script src="js/session-persistence-startup-guard.js?v=20260930h682e011"><\/script>');
document.write('<script src="js/save-snapshot-core.js?v=20261208saveSafety4"><\/script>');
document.write('<script src="js/autosave-pause.js?v=20261109festivalaudit4"><\/script>'); // Dev Companion autosave pause; checked by the folder core + checkpoint manager below.
document.write('<script src="js/quick-save.js?v=20261211ancestorSaveAudit2"><\/script>'); // Dev Companion quick save/load; its pending load is applied by FolderSavePrimary at boot.
document.write('<script src="js/browser-drive-config.js?v=20261127drive1"><\/script>');
document.write('<script src="js/browser-drive-folder.js?v=20261127driveReview2"><\/script>');
document.write('<script src="js/autosave-scheduler.js?v=20261209hashRetry1"><\/script>');
document.write('<script src="js/local-save-folder-core.js?v=20261210damagedSaveSelect2"><\/script>');
document.write('<script src="js/folder-save-primary.js?v=20261210bootShellAudit1"><\/script>');
document.write('<script src="js/folder-save-empty-bootstrap.js?v=20260914a"><\/script>');
document.write('<script src="js/folder-save-device-provenance.js?v=20261210bootShellAudit1"><\/script>');
document.write('<script src="js/folder-save-runtime-flush.js?v=20261208saveSafety3"><\/script>');
document.write('<script src="js/save-checkpoint-manager.js?v=20261210damagedSaveSelect1"><\/script>');
document.write('<script src="js/folder-save-quit-guard.js?v=20261212resetAll1"><\/script>');
document.write('<script src="js/folder-save-debug-ui.js?v=20261211ancestorSaveAudit2"><\/script>');
document.write('<script src="js/local-save-flow.js?v=20260812a"><\/script>');
document.write('<script src="js/save-startup-gate.js?v=20261215savePortraitPriority1"><\/script>');
