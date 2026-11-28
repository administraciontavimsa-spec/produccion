"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { applicationDefault, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getDatabase } = require("firebase-admin/database");

const PROJECT_ID = "monitoreo-de-produccion-18350";
const DATABASE_URL = "https://monitoreo-de-produccion-18350-default-rtdb.firebaseio.com";
const COMPANY_ROOT = "tavimsa";
const apply = process.argv.includes("--apply");
const backupArgument = process.argv.find(argument => argument.startsWith("--backup="));
const backupPath = backupArgument ? path.resolve(backupArgument.slice("--backup=".length)) : "";
const repositoryRoot = path.resolve(__dirname, "../..");

initializeApp({
  credential: applicationDefault(),
  projectId: PROJECT_ID,
  databaseURL: DATABASE_URL
});

function usernameFor(record, key) {
  const username = String(record.username || key || "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(username)) {
    throw new Error(`Nombre de usuario inválido en el registro "${key}".`);
  }
  return username;
}

function asPermissionMap(value, fallback = []) {
  if (Array.isArray(value)) {
    const map = Object.fromEntries([...new Set(value)].filter(item => typeof item === "string").map(item => [item, true]));
    return Object.keys(map).length ? map : { _empty: true };
  }
  if (value && typeof value === "object") {
    const map = Object.fromEntries(Object.entries(value).filter(([, enabled]) => enabled === true));
    return Object.keys(map).length ? map : { _empty: true };
  }
  return asPermissionMap(fallback);
}

function defaultPermissions(role) {
  const stages = [
    "recoleccion", "recepcion", "desensamble", "val_mecanica", "val_electrica",
    "cotizacion", "auto_cliente", "almacen", "rep_mecanica", "rep_electrica",
    "ensamble", "pruebas", "detallado", "entrega"
  ];
  const templates = {
    admin: { tabs: ["tv", "scanner", "photos", "reception", "history", "users"], scannerMode: "all", allowedStages: stages, canUploadPhotos: true, canDeletePhotos: true },
    almacen: { tabs: ["scanner"], scannerMode: "specific", allowedStages: ["almacen"], canUploadPhotos: false, canDeletePhotos: false },
    fotos: { tabs: ["photos"], scannerMode: "specific", allowedStages: [], canUploadPhotos: true, canDeletePhotos: true },
    operador: { tabs: ["tv"], scannerMode: "specific", allowedStages: [], canUploadPhotos: false, canDeletePhotos: false },
    supervisor: { tabs: ["scanner", "photos", "reception"], scannerMode: "all", allowedStages: stages, canUploadPhotos: true, canDeletePhotos: false },
    custom: { tabs: ["scanner"], scannerMode: "specific", allowedStages: ["almacen"], canUploadPhotos: false, canDeletePhotos: false }
  };
  const permissions = value => asPermissionMap(value);
  const source = templates[role] || templates.custom;
  return {
    tabs: permissions(source.tabs),
    scannerMode: source.scannerMode,
    allowedStages: permissions(source.allowedStages),
    canUploadPhotos: source.canUploadPhotos,
    canDeletePhotos: source.canDeletePhotos
  };
}

function normalizePermissions(value, role) {
  const fallback = defaultPermissions(role);
  const input = value && typeof value === "object" ? value : fallback;
  const scannerMode = input.scannerMode === "all" ? "all" : "specific";
  const allowedStages = asPermissionMap(input.allowedStages, Object.keys(fallback.allowedStages));
  return {
    tabs: asPermissionMap(input.tabs, Object.keys(fallback.tabs)),
    scannerMode,
    allowedStages: scannerMode === "all" ? fallback.allowedStages : allowedStages,
    canUploadPhotos: input.canUploadPhotos === true || (!("canUploadPhotos" in input) && fallback.canUploadPhotos),
    canDeletePhotos: input.canDeletePhotos === true || (!("canDeletePhotos" in input) && fallback.canDeletePhotos)
  };
}

function makeBackupPath() {
  const directory = path.join(os.homedir(), ".firebase-backups");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return path.join(directory, `tavimsa-users-before-auth-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
}

async function main() {
  const database = getDatabase();
  const usersRef = database.ref(`${COMPANY_ROOT}/users`);
  const snapshot = await usersRef.once("value");
  const legacyUsers = snapshot.val();
  if (!legacyUsers || typeof legacyUsers !== "object") {
    throw new Error("No hay usuarios legacy en /tavimsa/users. No se modificó la base; el primer administrador debe crearse con el procedimiento de bootstrap.");
  }

  const records = Object.entries(legacyUsers).map(([key, record]) => {
    if (!record || typeof record !== "object") throw new Error(`Perfil inválido: ${key}`);
    const username = usernameFor(record, key);
    if (typeof record.passwordHash !== "string" || !/^[a-f0-9]{64}$/i.test(record.passwordHash)) {
      throw new Error(`El hash de "${username}" no es SHA-256 hexadecimal de 64 caracteres. No se modificó la base.`);
    }
    return { key, record, username, email: `${username}@empresa.local` };
  });
  if (!records.some(record => record.username === "admin" && record.record.role === "admin")) {
    throw new Error('No se encontró el usuario legacy "admin" con rol admin; no se modificó la base.');
  }
  if (new Set(records.map(record => record.username)).size !== records.length) {
    throw new Error("Hay nombres de usuario duplicados; resuélvelos antes de migrar.");
  }

  console.log(`Se validaron ${records.length} cuentas en ${PROJECT_ID}.`);
  console.log("Las contraseñas no se imprimirán. Motors y fotos no serán modificados.");
  if (!apply) {
    console.log("Simulación completada sin escrituras. Repite con --apply cuando quieras migrar.");
    return;
  }

  const chosenBackup = backupPath || makeBackupPath();
  if (chosenBackup === repositoryRoot || chosenBackup.startsWith(`${repositoryRoot}${path.sep}`)) {
    throw new Error("El respaldo debe guardarse fuera del repositorio.");
  }
  fs.mkdirSync(path.dirname(chosenBackup), { recursive: true, mode: 0o700 });
  fs.writeFileSync(chosenBackup, JSON.stringify({ users: legacyUsers }, null, 2), { flag: "wx", mode: 0o600 });
  fs.chmodSync(chosenBackup, 0o600);
  console.log(`Respaldo de usuarios creado fuera del repositorio: ${chosenBackup}`);

  const auth = getAuth();
  const resolved = new Map();
  const pendingImport = [];
  for (const record of records) {
    try {
      const existing = await auth.getUserByEmail(record.email);
      resolved.set(record.username, existing.uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
      pendingImport.push({
        email: record.email,
        displayName: String(record.record.nombre || record.username).slice(0, 120),
        disabled: false,
        passwordHash: Buffer.from(record.record.passwordHash, "hex")
      });
    }
  }

  const importErrors = [];
  for (let offset = 0; offset < pendingImport.length; offset += 1000) {
    const batch = pendingImport.slice(offset, offset + 1000);
    const result = await auth.importUsers(batch, { hash: { algorithm: "SHA256" } });
    for (const imported of result.users) {
      const username = imported.email.slice(0, imported.email.indexOf("@")).toLowerCase();
      resolved.set(username, imported.uid);
    }
    for (const item of result.errors) {
      importErrors.push(`${item.index}: ${item.error.message}`);
    }
  }
  if (importErrors.length) {
    throw new Error(`Firebase no importó todas las cuentas:\n${importErrors.join("\n")}\nLos perfiles legacy permanecen intactos; revisa los errores y vuelve a ejecutar.`);
  }

  const profiles = {};
  const permissions = {};
  for (const record of records) {
    const uid = resolved.get(record.username);
    if (!uid) throw new Error(`No se pudo resolver el UID de "${record.username}". Los perfiles legacy permanecen intactos.`);
    const legacyRole = String(record.record.role || "custom");
    profiles[uid] = {
      nombre: String(record.record.nombre || record.username).slice(0, 120),
      rol: legacyRole === "admin" ? "admin" : "operador",
      activo: record.record.activo !== false && record.record.active !== false,
      empresaId: COMPANY_ROOT
    };
    permissions[uid] = {
      username: record.username,
      legacyRole,
      permissions: normalizePermissions(record.record.permissions, legacyRole)
    };
  }

  await database.ref(COMPANY_ROOT).update({
    users: profiles,
    permissions
  });
  console.log("Migración terminada. Los perfiles se indexaron por UID y ya no guardan passwordHash.");
  console.log(`UID administrador: ${resolved.get("admin")}`);
}

main().catch(error => {
  console.error(error.message || error);
  process.exitCode = 1;
});
