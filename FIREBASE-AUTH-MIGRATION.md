# Migración de TAVIMSA a Firebase Authentication

El código de la aplicación y las reglas están preparados para el proyecto
`monitoreo-de-produccion-18350`. Este procedimiento no cambia motores ni fotos.
No publiques las reglas cerradas hasta que exista al menos un perfil admin con
el UID correcto en `/tavimsa/users`.

## 1. Comprueba los usuarios legacy

En Realtime Database revisa `/tavimsa/users`. Si contiene usuarios con un
`passwordHash` SHA-256 hexadecimal de 64 caracteres, usa el migrador para crear
sus cuentas Auth con las contraseñas actuales y asociarlas a sus UIDs. Este
proceso preserva nombres, roles y permisos y guarda un respaldo local restringido
antes de reemplazar ese nodo. No modifica `/tavimsa/motors` ni `/tavimsa/photos`.

Desde la raíz del proyecto, en un equipo donde tengas acceso administrativo al
proyecto y Google Cloud CLI:

```sh
npm --prefix tools/migrate-users install
gcloud auth application-default login
gcloud config set project monitoreo-de-produccion-18350
npm --prefix tools/migrate-users run migrate
```

La primera ejecución es simulación y no escribe datos. Revisa su resultado. Si
valida todas las cuentas y quieres aplicar la migración:

```sh
npm --prefix tools/migrate-users run migrate -- --apply
```

Guarda en privado la ruta del respaldo que imprime el comando. No lo subas al
repositorio ni lo compartas: contiene los hashes legacy. El migrador requiere
permisos administrativos de Firebase Authentication y Realtime Database. No
ejecutes `--apply` si la simulación reporta cuentas inválidas, hash incompatible
o ausencia del usuario `admin`.

## 2. Si la base no tiene usuarios legacy migrables

En Firebase Console, crea en **Authentication → Usuarios** la cuenta
`admin@empresa.local` con la contraseña que quieras usar. Copia su UID. En
Realtime Database crea exactamente estos nodos, sustituyendo `UID_COPIADO` y
el nombre visible:

`/tavimsa/users/UID_COPIADO`

```json
{
  "nombre": "Administrador",
  "rol": "admin",
  "activo": true,
  "empresaId": "tavimsa"
}
```

`/tavimsa/permissions/UID_COPIADO`

```json
{
  "username": "admin",
  "legacyRole": "admin",
  "permissions": {
    "tabs": {
      "tv": true,
      "scanner": true,
      "photos": true,
      "reception": true,
      "history": true,
      "users": true
    },
    "scannerMode": "all",
    "allowedStages": {
      "recoleccion": true,
      "recepcion": true,
      "desensamble": true,
      "val_mecanica": true,
      "val_electrica": true,
      "cotizacion": true,
      "auto_cliente": true,
      "almacen": true,
      "rep_mecanica": true,
      "rep_electrica": true,
      "ensamble": true,
      "pruebas": true,
      "detallado": true,
      "entrega": true
    },
    "canUploadPhotos": true,
    "canDeletePhotos": true
  }
}
```

Si hay cuentas legacy que quieras conservar, no las borres: tendrán que crearse
en Authentication y recibir perfiles por UID antes de que puedan iniciar sesión
con las reglas nuevas. Las contraseñas de Authentication no se pueden leer desde
Firebase; si no se pueden importar sus hashes, habrá que asignar una contraseña
nueva a cada cuenta.

## 3. Publica reglas y aplicación

1. Confirma que el perfil anterior existe y su UID corresponde a la cuenta Auth.
2. En **Realtime Database → Reglas**, reemplaza las reglas abiertas por el
   contenido completo de [`database.rules.json`](./database.rules.json) y pulsa
   **Publicar**. No vuelvas a usar `.read: true` ni `.write: true`.
3. Publica el `index.html` actualizado donde alojas la aplicación.
4. En Authentication, agrega el dominio de alojamiento a **Dominios autorizados**
   si no está incluido.
5. Inicia sesión como `admin` (la aplicación lo convierte internamente en
   `admin@empresa.local`) y prueba producción y administración de usuarios.

Los operadores que ya tengan cuenta pueden continuar usando su nombre y
contraseña actuales cuando sus hashes se importen correctamente. Una cuenta
creada por la aplicación usa el mismo formato `usuario@empresa.local`. Esas
direcciones son internas, no reciben correo; los usuarios pueden cambiar su
contraseña desde la aplicación, pero la recuperación por correo no está
disponible.

## Verificación local

```sh
npx firebase-tools emulators:exec --project demo-tavimsa-rules --only database "npm --prefix tools/migrate-users run test:rules"
```

El proyecto no se ha modificado en Firebase Console ni se ha desplegado desde
este repositorio. La publicación y la migración real requieren autorización del
propietario del proyecto.
