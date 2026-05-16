import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import { pool } from "@workspace/db";
import { requireApiKey, requireWorkerKey } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/admin";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

async function ensureToolFilesTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tool_files (
      id          SERIAL PRIMARY KEY,
      filename    TEXT NOT NULL,
      mime_type   TEXT NOT NULL DEFAULT 'application/octet-stream',
      file_data   BYTEA NOT NULL,
      file_size   INTEGER NOT NULL,
      uploaded_at TIMESTAMP NOT NULL DEFAULT NOW(),
      uploaded_by TEXT NOT NULL DEFAULT 'admin',
      version     INTEGER NOT NULL DEFAULT 1
    )
  `);
}

router.post("/tool/upload", requireApiKey, requireAdmin, upload.single("file"), async (req: Request, res: Response) => {
  try {
    await ensureToolFilesTable();

    if (!req.file) {
      res.status(400).json({ error: "No file provided. Use multipart/form-data with field name 'file'." });
      return;
    }

    const { originalname, mimetype, buffer, size } = req.file;

    await pool.query(`DELETE FROM tool_files`);

    await pool.query(
      `INSERT INTO tool_files (filename, mime_type, file_data, file_size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [originalname, mimetype, buffer, size, "admin"]
    );

    logger.info({ filename: originalname, size }, "Tool file uploaded by admin");

    res.json({
      success: true,
      filename: originalname,
      size,
      mimeType: mimetype,
      uploadedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    logger.error({ err }, "Tool upload failed");
    res.status(500).json({ error: "Upload failed", detail: err?.message });
  }
});

router.get("/tool/info", requireApiKey, requireAdmin, async (_req: Request, res: Response) => {
  try {
    await ensureToolFilesTable();
    const result = await pool.query(
      `SELECT id, filename, mime_type, file_size, uploaded_at, version FROM tool_files ORDER BY id DESC LIMIT 1`
    );
    if (result.rows.length === 0) {
      res.json({ exists: false });
      return;
    }
    const row = result.rows[0];
    res.json({
      exists: true,
      filename: row.filename,
      mimeType: row.mime_type,
      size: row.file_size,
      uploadedAt: row.uploaded_at,
      version: row.version,
    });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to get tool info", detail: err?.message });
  }
});

router.delete("/tool/delete", requireApiKey, requireAdmin, async (_req: Request, res: Response) => {
  try {
    await ensureToolFilesTable();
    await pool.query(`DELETE FROM tool_files`);
    logger.info("Tool file deleted by admin");
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to delete tool", detail: err?.message });
  }
});

router.get("/tool/download", requireWorkerKey, async (req: Request, res: Response) => {
  try {
    await ensureToolFilesTable();
    const result = await pool.query(
      `SELECT filename, mime_type, file_data, file_size FROM tool_files ORDER BY id DESC LIMIT 1`
    );
    if (result.rows.length === 0) {
      res.status(404).json({ error: "No tool file uploaded yet. Contact your admin." });
      return;
    }
    const { filename, mime_type, file_data, file_size } = result.rows[0];

    logger.info({ filename, size: file_size }, "Tool downloaded by worker");

    res.setHeader("Content-Type", mime_type);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", file_size);
    res.setHeader("Cache-Control", "no-store");
    res.send(file_data);
  } catch (err: any) {
    logger.error({ err }, "Tool download failed");
    res.status(500).json({ error: "Download failed", detail: err?.message });
  }
});

export default router;
