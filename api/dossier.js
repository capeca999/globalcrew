import { requireAuth } from './_auth.js';
import { listObjects, putObject, deleteObject, checkWriteBudget } from './_blog-utils.js';

// One function handles all dossier-related operations, picked by HTTP method:
//   GET    /api/dossier             -> serves the current PDF inline (public — this is what /dossier resolves to via vercel.json)
//   GET    /api/dossier?info=1      -> JSON with the current file's name/date (auth — used by the admin panel)
//   POST   /api/dossier    (auth)   -> upload a new PDF, replacing whichever one was there before
//   DELETE /api/dossier    (auth)   -> remove the current dossier PDF
//
// Admin panel is the only way to change this — whichever PDF is uploaded
// from the "Dossier" tab is the one served at /dossier. Only one PDF ever
// lives in the dossier/ folder, so there's no "most recent wins" ambiguity.
export const config = { api: { bodyParser: { sizeLimit: '20mb' } } };

const FOLDER = 'dossier/';
const PDF_RE = /\.pdf$/i;

function baseName(pathname) {
  return pathname.split('/').pop();
}

async function latestDossierBlob() {
  const blobs = await listObjects(FOLDER);
  const pdfs = blobs.filter((b) => PDF_RE.test(b.pathname));
  if (!pdfs.length) return null;
  pdfs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  return pdfs[0];
}

async function handleInfo(request, response) {
  const session = requireAuth(request, response);
  if (!session) return;

  try {
    const latest = await latestDossierBlob();
    return response.status(200).json({
      file: latest ? { name: baseName(latest.pathname), uploadedAt: latest.uploadedAt } : null,
    });
  } catch (err) {
    return response.status(500).json({ error: err.message });
  }
}

async function handleServe(request, response) {
  try {
    const latest = await latestDossierBlob();
    if (!latest) {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return response.status(404).send('No hay ningún dossier disponible todavía.');
    }

    const fileRes = await fetch(latest.url);
    if (!fileRes.ok) {
      return response.status(502).send('No se ha podido cargar el dossier');
    }
    const arrayBuffer = await fileRes.arrayBuffer();

    // inline (not attachment) so the browser opens its own PDF viewer
    // instead of forcing a download.
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', 'inline; filename="dossier-global-crew.pdf"');
    response.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
    return response.status(200).send(Buffer.from(arrayBuffer));
  } catch (err) {
    return response.status(500).send('Error al cargar el dossier');
  }
}

async function handleUpload(request, response) {
  const session = requireAuth(request, response);
  if (!session) return;

  const budget = await checkWriteBudget();
  if (!budget.allowed) {
    return response.status(503).json({ error: 'Se ha alcanzado el límite de seguridad de operaciones de este mes. Vuelve a intentarlo el mes que viene, o contacta con el desarrollador.' });
  }

  const { pdfBase64, filename } = request.body || {};
  if (!pdfBase64) return response.status(400).json({ error: 'Falta el PDF' });

  try {
    // Only one dossier lives at a time, so clear out whatever was there
    // before uploading the new one.
    const existing = await listObjects(FOLDER);
    await Promise.all(existing.filter((b) => PDF_RE.test(b.pathname)).map((b) => deleteObject(b.pathname)));

    const rawName = (filename && filename.trim()) || 'dossier.pdf';
    const safeName = rawName.endsWith('.pdf') ? rawName : `${rawName}.pdf`;
    const buffer = Buffer.from(pdfBase64, 'base64');
    await putObject(`${FOLDER}${safeName}`, buffer, 'application/pdf');

    return response.status(200).json({ ok: true });
  } catch (err) {
    return response.status(500).json({ error: err.message });
  }
}

async function handleDelete(request, response) {
  const session = requireAuth(request, response);
  if (!session) return;

  const budget = await checkWriteBudget();
  if (!budget.allowed) {
    return response.status(503).json({ error: 'Se ha alcanzado el límite de seguridad de operaciones de este mes. Vuelve a intentarlo el mes que viene, o contacta con el desarrollador.' });
  }

  try {
    const existing = await listObjects(FOLDER);
    await Promise.all(existing.filter((b) => PDF_RE.test(b.pathname)).map((b) => deleteObject(b.pathname)));
    return response.status(200).json({ ok: true });
  } catch (err) {
    return response.status(500).json({ error: err.message });
  }
}

export default async function handler(request, response) {
  if (request.method === 'GET') {
    if (request.query && request.query.info === '1') return handleInfo(request, response);
    return handleServe(request, response);
  }
  if (request.method === 'POST') return handleUpload(request, response);
  if (request.method === 'DELETE') return handleDelete(request, response);
  return response.status(405).json({ error: 'Método no permitido' });
}
