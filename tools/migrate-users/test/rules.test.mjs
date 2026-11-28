import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after, before, beforeEach } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { ref, get, set, remove } from "firebase/database";

const rules = JSON.parse(fs.readFileSync(new URL("../../../database.rules.json", import.meta.url), "utf8"));
let environment;

const motorFixture = {
  id: "MT-2026-001",
  cliente: "Cliente",
  equipo: "Motor",
  serie: "SN-1",
  prioridad: "normal",
  fechaIngreso: "2026-11-28",
  fechaLimite: "2026-12-01",
  estado: "ACTIVO",
  almacenChecklist: { electrico: false, mecanico: false, fracciones: false },
  etapas: Object.fromEntries([
    "recoleccion", "recepcion", "desensamble", "val_mecanica", "val_electrica",
    "cotizacion", "auto_cliente", "almacen", "rep_mecanica", "rep_electrica",
    "ensamble", "pruebas", "detallado", "entrega"
  ].map(stage => [stage, {
    status: stage === "recepcion" ? "finalizado" : "pendiente",
    responsable: "",
    nota: "",
    updatedAt: ""
  }])),
  historial: {
    "0": { fecha: "2026-11-28", usuario: "admin", mensaje: "Alta inicial" }
  }
};

const initialData = {
  tavimsa: {
    users: {
      adminUid: { nombre: "Admin", rol: "admin", activo: true, empresaId: "tavimsa" },
      operatorUid: { nombre: "Operador", rol: "operador", activo: true, empresaId: "tavimsa" },
      photoUid: { nombre: "Fotos", rol: "operador", activo: true, empresaId: "tavimsa" },
      receptionUid: { nombre: "Recepción", rol: "operador", activo: true, empresaId: "tavimsa" },
      inactiveUid: { nombre: "Inactivo", rol: "operador", activo: false, empresaId: "tavimsa" }
    },
    permissions: {
      adminUid: {
        username: "admin",
        legacyRole: "admin",
        permissions: {
          tabs: { tv: true, scanner: true, photos: true, reception: true, history: true, users: true },
          scannerMode: "all",
          allowedStages: { almacen: true },
          canUploadPhotos: true,
          canDeletePhotos: true
        }
      },
      operatorUid: {
        username: "almacen",
        legacyRole: "almacen",
        permissions: {
          tabs: { scanner: true },
          scannerMode: "specific",
          allowedStages: { almacen: true },
          canUploadPhotos: false,
          canDeletePhotos: false
        }
      },
      photoUid: {
        username: "fotos",
        legacyRole: "fotos",
        permissions: {
          tabs: { photos: true },
          scannerMode: "specific",
          allowedStages: { _empty: true },
          canUploadPhotos: true,
          canDeletePhotos: false
        }
      },
      receptionUid: {
        username: "recepcion",
        legacyRole: "supervisor",
        permissions: {
          tabs: { reception: true },
          scannerMode: "specific",
          allowedStages: { _empty: true },
          canUploadPhotos: false,
          canDeletePhotos: false
        }
      },
      inactiveUid: {
        username: "inactivo",
        legacyRole: "operador",
        permissions: {
          tabs: { tv: true },
          scannerMode: "specific",
          allowedStages: { _empty: true },
          canUploadPhotos: false,
          canDeletePhotos: false
        }
      }
    },
    motors: { "MT-2026-001": motorFixture }
  }
};

before(async () => {
  environment = await initializeTestEnvironment({
    projectId: "demo-tavimsa-rules",
    database: {
      host: "127.0.0.1",
      port: 9000,
      rules: JSON.stringify(rules)
    }
  });
});

beforeEach(async () => {
  await environment.clearDatabase();
  await environment.withSecurityRulesDisabled(async context => {
    await set(ref(context.database(), "/"), initialData);
  });
});

after(async () => {
  await environment?.cleanup();
});

test("denies unauthenticated and inactive production access", async () => {
  const anonymousDb = environment.unauthenticatedContext().database();
  const inactiveDb = environment.authenticatedContext("inactiveUid").database();
  await assertFails(get(ref(anonymousDb, "tavimsa/motors")));
  await assertFails(set(ref(anonymousDb, "tavimsa/motors/unauthorized"), motorFixture));
  await assertFails(get(ref(inactiveDb, "tavimsa/motors")));
});

test("allows active users to read production and only read their own profile", async () => {
  const operatorDb = environment.authenticatedContext("operatorUid").database();
  await assertSucceeds(get(ref(operatorDb, "tavimsa/motors")));
  await assertSucceeds(get(ref(operatorDb, "tavimsa/users/operatorUid")));
  await assertFails(get(ref(operatorDb, "tavimsa/users")));
  await assertFails(get(ref(operatorDb, "tavimsa/users/adminUid")));
  await assertSucceeds(get(ref(operatorDb, "tavimsa/permissions/operatorUid")));
  await assertFails(get(ref(operatorDb, "tavimsa/permissions")));
});

test("operators may update assigned stages and append, but never alter or remove history", async () => {
  const operatorDb = environment.authenticatedContext("operatorUid").database();
  await assertSucceeds(set(ref(operatorDb, "tavimsa/motors/MT-2026-001/etapas/almacen"), {
    status: "proceso",
    responsable: "Almacén",
    nota: "Revisando",
    updatedAt: "2026-11-28"
  }));
  await assertFails(set(ref(operatorDb, "tavimsa/motors/MT-2026-001/etapas/entrega"), {
    status: "finalizado",
    responsable: "Operador",
    nota: "",
    updatedAt: "2026-11-28"
  }));
  await assertSucceeds(set(ref(operatorDb, "tavimsa/motors/MT-2026-001/historial/1"), {
    fecha: "2026-11-28",
    usuario: "almacen",
    mensaje: "Etapa de almacén iniciada"
  }));
  await assertFails(set(ref(operatorDb, "tavimsa/motors/MT-2026-001/historial/0"), {
    fecha: "2026-11-28",
    usuario: "almacen",
    mensaje: "Historia alterada"
  }));
  await assertFails(remove(ref(operatorDb, "tavimsa/motors/MT-2026-001/historial/0")));
  await assertFails(set(ref(operatorDb, "tavimsa/motors/MT-2026-001/cliente"), "Otro cliente"));
  await assertFails(remove(ref(operatorDb, "tavimsa/motors/MT-2026-001")));
});

test("only admins may manage profiles and delete production records", async () => {
  const operatorDb = environment.authenticatedContext("operatorUid").database();
  const adminDb = environment.authenticatedContext("adminUid").database();
  await assertFails(set(ref(operatorDb, "tavimsa/users/newUid"), {
    nombre: "Intruso",
    rol: "admin",
    activo: true,
    empresaId: "tavimsa"
  }));
  await assertSucceeds(set(ref(adminDb, "tavimsa/users/newUid"), {
    nombre: "Nuevo",
    rol: "operador",
    activo: true,
    empresaId: "tavimsa"
  }));
  await assertFails(set(ref(adminDb, "tavimsa/users/newUid/passwordHash"), "legacy-secret"));
  await assertSucceeds(remove(ref(adminDb, "tavimsa/motors/MT-2026-001")));
});

test("reception users can create motors but cannot forge history authorship", async () => {
  const receptionDb = environment.authenticatedContext("receptionUid").database();
  const motor = {
    ...motorFixture,
    id: "MT-2026-002",
    historial: {
      "0": { fecha: "2026-11-28", usuario: "admin", mensaje: "Alta inicial" }
    }
  };
  await assertFails(set(ref(receptionDb, "tavimsa/motors/MT-2026-002"), motor));
  motor.historial["0"].usuario = "recepcion";
  motor.etapas.almacen.status = "finalizado";
  await assertFails(set(ref(receptionDb, "tavimsa/motors/MT-2026-002"), motor));
  motor.etapas.almacen.status = "pendiente";
  await assertSucceeds(set(ref(receptionDb, "tavimsa/motors/MT-2026-002"), motor));
});

test("photo permissions are enforced by the rules", async () => {
  const operatorDb = environment.authenticatedContext("operatorUid").database();
  const photoDb = environment.authenticatedContext("photoUid").database();
  const adminDb = environment.authenticatedContext("adminUid").database();
  const photo = {
    id: "PH_1",
    caption: "Evidencia",
    fecha: "2026-11-28",
    createdAtMs: 1795835000000,
    usuario: "fotos",
    dataUrl: "data:image/jpeg;base64,AA=="
  };
  await assertFails(set(ref(operatorDb, "tavimsa/photos/MT-2026-001/PH_1"), photo));
  await assertSucceeds(set(ref(photoDb, "tavimsa/photos/MT-2026-001/PH_1"), photo));
  await assertFails(remove(ref(photoDb, "tavimsa/photos/MT-2026-001/PH_1")));
  await assertFails(set(ref(photoDb, "tavimsa/photos/MT-2026-001/PH_2"), {
    ...photo,
    id: "PH_2",
    extra: "unexpected"
  }));
  await assertSucceeds(remove(ref(adminDb, "tavimsa/photos/MT-2026-001/PH_1")));
});
