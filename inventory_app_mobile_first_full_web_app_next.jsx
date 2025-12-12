# InventoryApp — Mobile-first Web App (Complete blueprint + starter code)

**Stack recommendation (mejor elección para tu caso):**
- **Frontend:** Next.js (React) + TypeScript — rendimiento, SEO y Server-side/Edge options.
- **UI / styling:** Tailwind CSS + shadcn/ui (componentes accesibles) — diseño moderno, móvil primero.
- **Backend / API:** Next.js API Routes (Node.js) con TypeScript. Esto mantiene frontend y backend en el mismo repo y facilita despliegue en Vercel.
- **Base de datos:** **PostgreSQL** (gestionado: Supabase o Railway/PlanetScale no, PlanetScale es MySQL). PostgreSQL es ideal por transacciones, consistencia y compatibilidad con Prisma.
- **ORM:** Prisma — desarrollo rápido, tipado + migraciones.
- **Autenticación:** JWT + refresh tokens y política de `pending` para cuentas. Admin aprueba solicitudes (registro por solicitud).
- **Excel sync:** exceljs en el servidor para leer/actualizar la plantilla Excel que ya tienes. Alternativa: Google Sheets API si prefieres sincronizar en la nube.
- **Hosting / despliegue:** Frontend/API en Vercel, DB en Supabase / Railway. Archivos (plantilla y exports) en storage de Supabase o S3.

---

## Qué incluye este repo (entregable completo)
1. Estructura de proyecto Next.js + TypeScript.
2. Esquema de Prisma para la BD (users, signupRequests, inventoryItems, inventoryLogs).
3. API routes: signup request, admin approve, login (JWT), inventory CRUD, adjust qty, export Excel.
4. Utilities: jwt, bcrypt, exceljs integration, file upload (multer-equivalente using Next file API with storage).
5. Frontend pages: Landing (public), Request Signup, Login, Inventory (mobile-first), AdminPanel.
6. Componentes UI con Tailwind + shadcn style (cards, modals, table optimizada para móvil), Location selector.
7. README con instrucciones para setup local, variables de entorno y despliegue.
8. Scripts para export automático a Excel usando plantilla (subir plantilla a Storage y `GET /api/inventory/export` devuelve archivo).

---

# README (resumen ejecutable)

## Requisitos
- Node.js 18+
- yarn o npm
- PostgreSQL (puedes usar Supabase o Railway)
- Git

## Variables de entorno (.env)
```
DATABASE_URL=postgresql://user:pass@host:5432/dbname
JWT_SECRET=tu_secreto_largo_aqui
NEXT_PUBLIC_API_URL=http://localhost:3000
STORAGE_PATH=./storage   # local dev, en prod usar Supabase or S3
TEMPLATE_PATH=./storage/template.xlsx
```

## Comandos
```
# instalar
yarn
# migrar DB (Prisma)
yarn prisma migrate dev
# correr dev
yarn dev
```

---

# Prisma schema (prisma/schema.prisma)
```prisma
generator client { provider = "prisma-client-js" }

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id           Int      @id @default(autoincrement())
  name         String
  email        String   @unique
  passwordHash String?
  role         String   @default("user") // 'user' | 'admin'
  pending      Boolean  @default(true)
  createdAt    DateTime @default(now())
  createdItems InventoryItem[] @relation("creator")
}

model SignupRequest {
  id         Int      @id @default(autoincrement())
  name       String
  email      String   @unique
  message    String?
  requestedAt DateTime @default(now())
}

model InventoryItem {
  id         Int      @id @default(autoincrement())
  model      String
  station    String?
  line       String?
  operation  String?
  location   String
  quantity   Int      @default(0)
  createdBy  Int?
  creator    User?    @relation(fields: [createdBy], references: [id], name: "creator")
  logs       InventoryLog[]
  createdAt  DateTime @default(now())
}

model InventoryLog {
  id        Int      @id @default(autoincrement())
  itemId    Int
  item      InventoryItem @relation(fields: [itemId], references: [id])
  userId    Int
  user      User @relation(fields: [userId], references: [id])
  change    Int
  note      String?
  createdAt DateTime @default(now())
}
```

---

# Rutas API (resumen)

- `POST /api/auth/request-signup` — crear solicitud. Crea SignupRequest.
- `GET /api/admin/pending` — admin obtiene signupRequests.
- `POST /api/admin/approve` — admin aprueba: crea User (pending=false), set password temporal o envía link.
- `POST /api/auth/login` — retorna access + refresh token solo si pending=false.
- `GET /api/auth/me` — user info.

- `GET /api/inventory` — lista (filtros query: model, location, line, station).
- `POST /api/inventory` — crear item (location obligatorio).
- `PATCH /api/inventory/:id/qty` — ajustar cantidad (atomic, con transacción Prisma).
- `PUT /api/inventory/:id` — editar metadatos.
- `DELETE /api/inventory/:id` — eliminar (admin only).
- `GET /api/inventory/export` — genera Excel a partir de plantilla y devuelve.

---

# Código clave (snippets)

## JWT helper (utils/jwt.ts)
```ts
import jwt from 'jsonwebtoken'
export const sign = (payload: object, opts={}) => jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: '8h', ...opts })
export const verify = (token: string) => jwt.verify(token, process.env.JWT_SECRET!)
```

## Auth middleware (pages/api/_middlewares.ts)
```ts
import { NextApiRequest, NextApiResponse } from 'next'
import { verify } from '../../utils/jwt'

export function withAuth(handler) {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    const auth = req.headers.authorization?.split(' ')[1]
    if (!auth) return res.status(401).json({error:'Unauth'})
    try {
      const payload: any = verify(auth)
      // attach user id and role
      req['user'] = { id: payload.sub, role: payload.role }
      return handler(req,res)
    } catch(e) { return res.status(401).json({error:'Invalid token'}) }
  }
}
```

## Sample API: POST /api/auth/request-signup
```ts
// pages/api/auth/request-signup.ts
import { NextApiRequest, NextApiResponse } from 'next'
import prisma from '../../../lib/prisma'
export default async function handler(req:NextApiRequest,res:NextApiResponse){
  if (req.method !== 'POST') return res.status(405).end()
  const { name, email, message } = req.body
  // basic validation
  if (!name || !email) return res.status(400).json({error:'name and email required'})
  try {
    await prisma.signupRequest.create({ data:{ name, email, message } })
    // notify admin (email / webhook) - optional
    return res.json({ ok:true, message:'Solicitud enviada' })
  } catch(e){ return res.status(500).json({error:'server'}) }
}
```

## Admin approve (POST /api/admin/approve)
```ts
// pages/api/admin/approve.ts
import { withAuth } from '../_middlewares'
export default withAuth(async (req,res)=>{
  if (req.method !== 'POST') return res.status(405).end()
  const actor = req['user']
  if (actor.role !== 'admin') return res.status(403).json({error:'forbidden'})
  const { email, name, tempPassword } = req.body
  // create user and mark pending=false
  const hash = await bcrypt.hash(tempPassword, 10)
  const user = await prisma.user.upsert({ where:{ email }, update:{ pending:false, passwordHash:hash }, create:{ name, email, passwordHash:hash, pending:false } })
  // send email with temp password
  return res.json({ ok:true, userId: user.id })
})
```

## Inventory export (pages/api/inventory/export.ts)
```ts
import { NextApiRequest, NextApiResponse } from 'next'
import prisma from '../../../lib/prisma'
import ExcelJS from 'exceljs'
import fs from 'fs'

export default async function handler(req:NextApiRequest,res:NextApiResponse){
  const items = await prisma.inventoryItem.findMany({ orderBy:{ model: 'asc' } })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(process.env.TEMPLATE_PATH!)
  const sheet = workbook.getWorksheet(1)
  let startRow = 2
  items.forEach((it, i)=>{
    const row = sheet.getRow(startRow + i)
    row.getCell(1).value = it.model
    row.getCell(2).value = it.quantity
    row.getCell(3).value = it.station
    row.getCell(4).value = it.line
    row.getCell(5).value = it.operation
    row.getCell(6).value = it.location
    row.commit()
  })
  const outPath = `./storage/exports/inventory-${Date.now()}.xlsx`
  await workbook.xlsx.writeFile(outPath)
  res.setHeader('Content-Disposition', `attachment; filename=inventory-${Date.now()}.xlsx`)
  res.sendFile(outPath)
}
```

---

# Frontend (mobile-first) — paginas y componentes

## Páginas principales
- `/` Landing — explica flujo: solicitar cuenta o iniciar sesión.
- `/request-signup` — formulario simple (name, email, mensaje).
- `/login` — email + password.
- `/inventory` — diseño responsive; tarjeta por item en vista móvil; lista o tabla en tablet/desktop.
- `/admin` — lista de solicitudes, botones para aprobar/rechazar (admin only).

## Componentes clave
- `InventoryCard` — móvil: muestra modelo, qty grande, ubicación, botones (+ / - / editar).
- `NewItemForm` — modal full-screen en móvil para crear nuevo item (location obligatorio).
- `AdjustQtyModal` — selecciona +n o -n con campo nota.
- `ExportButton` — llama API y descarga archivo.

## Ejemplo: InventoryCard (Tailwind)
```tsx
export default function InventoryCard({item, onAdjust, onEdit}){
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm mb-3">
      <div className="flex justify-between items-start">
        <div>
          <h3 className="text-lg font-semibold">{item.model}</h3>
          <p className="text-sm">Loc: {item.location} • {item.station || '—'}</p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-bold">{item.quantity}</div>
          <div className="text-xs">pcs</div>
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <button onClick={()=>onAdjust(item)} className="flex-1 py-2 rounded-lg border">Ajustar</button>
        <button onClick={()=>onEdit(item)} className="py-2 px-4 rounded-lg bg-slate-900 text-white">Editar</button>
      </div>
    </div>
  )
}
```

---

# Seguridad detallada
- Validación server-side en todas las rutas.
- Protege `admin` endpoints con `role` check.
- Hash de contraseñas con bcrypt (salt 10+).
- JWT con `JWT_SECRET` fuerte; implementar refresh tokens si usuarios usan la app por largos periodos.
- Rate limiting en `/api/auth/login` y `/api/auth/request-signup`.
- CORS limitado si vas a servir API separado.

---

# UX / diseño móvil — recomendaciones concretas
- Layout: contenedor central de máximo 760px con padding lateral — en móvil usar full-width cards.
- Prioriza tipografía legible (font-size 16px base) y botones grandes (min-height 44px).
- Usa microinteracciones (framer-motion) al aprobar solicitudes / ajustar cantidades.
- En la pantalla inventory, permite: buscar (por modelo), filtros por ubicación/linea/estación, ordenar por cantidad asc/desc, vista compacta/expandida.
- Para ubicaciones, usa un select con autocomplete + opción para crear nueva ubicación.

---

# Integración con tu plantilla Excel
- Sube `template.xlsx` a `process.env.TEMPLATE_PATH` (Storage).
- `GET /api/inventory/export` lee plantilla y escribe filas a partir de la fila N (configurable).
- Si tu plantilla tiene celdas específicas (por ejemplo: Totales en A1), dime la estructura y adapto el mapeo.

---

# Deploy sugerido (rápido)
1. Push a GitHub.
2. Crear instancia de Supabase (DB + Storage).
3. Conectar Vercel a repo; configurar variables de entorno (DATABASE_URL apunta a Supabase).
4. Subir plantilla a Supabase Storage y poner TEMPLATE_PATH apuntando a esa URL o un job que descargue en build.

---

# ¿Qué entrego ahora?
He colocado todo el plan completo, el esquema Prisma, los principales endpoints y componentes en este documento para que los uses como starter. Si quieres, puedo ahora:

- **Generar el repo completo** (estructura de carpetas + archivos listos para clonar) y darte los archivos en el canvas o comprimidos.
- **Adaptar el mapeo del Excel** si subes la plantilla o pegas los encabezados/filas (necesito nombre de hoja, fila inicial, columnas exactas).
- **Generar las pantallas React completas** (Login, RequestSignup, Inventory, Admin) con código listo para pegar.

Dime cuál de las tres opciones quieres ahora y lo genero en este mismo canvas. Si eliges repo completo te lo dejaré listo para `yarn && yarn dev` (con instrucciones para rellenar envs).
