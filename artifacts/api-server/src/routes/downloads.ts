import { Router, type IRouter, type Request, type Response } from "express";
import {
  CancelDownloadParams,
  CancelDownloadResponse,
  DownloadArchiveParams,
  DownloadChapterArchiveParams,
  GetDownloadJobParams,
  GetDownloadJobResponse,
  StartDownloadBody,
  StartDownloadResponse,
} from "@workspace/api-zod";
import {
  cancelDownloadJob,
  createArchive,
  createDownloadJob,
  getDownloadJob,
  validateChapterUrls,
} from "../lib/chapter-downloads";

const router: IRouter = Router();

router.post("/downloads", async (req, res): Promise<void> => {
  const parsed = StartDownloadBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Kiểm tra tên truyện và danh sách link chương." });
    return;
  }

  try {
    await validateChapterUrls(parsed.data.chapters);
  } catch (error) {
    res.status(400).json({
      error:
        error instanceof Error
          ? error.message
          : "Link chương không hợp lệ hoặc không thể truy cập.",
    });
    return;
  }

  const job = await createDownloadJob(parsed.data.title, parsed.data.chapters);
  if (!job) {
    res.status(429).json({
      error: "Đang có một tác vụ tải khác. Hãy đợi tác vụ đó hoàn tất rồi thử lại.",
    });
    return;
  }

  res.status(202).json(StartDownloadResponse.parse({ jobId: job.id }));
});

router.get("/downloads/:jobId", (req, res): void => {
  const params = GetDownloadJobParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Mã tác vụ không hợp lệ." });
    return;
  }

  const job = getDownloadJob(params.data.jobId);
  if (!job) {
    res.status(404).json({ error: "Không tìm thấy tác vụ. Tệp tải có thể đã hết hạn." });
    return;
  }

  res.json(GetDownloadJobResponse.parse(job));
});

router.delete("/downloads/:jobId", async (req, res): Promise<void> => {
  const params = CancelDownloadParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Mã tác vụ không hợp lệ." });
    return;
  }

  const cancelled = await cancelDownloadJob(params.data.jobId);
  if (!cancelled) {
    res.status(404).json({ error: "Không tìm thấy tác vụ." });
    return;
  }

  res.json(CancelDownloadResponse.parse({ status: "cancelled" }));
});

router.get("/downloads/:jobId/archive", async (req, res): Promise<void> => {
  const params = DownloadArchiveParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Mã tác vụ không hợp lệ." });
    return;
  }
  await sendArchive(params.data.jobId, undefined, req, res);
});

router.get(
  "/downloads/:jobId/chapters/:chapterIndex/archive",
  async (req, res): Promise<void> => {
    const params = DownloadChapterArchiveParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Mã chương không hợp lệ." });
      return;
    }
    await sendArchive(params.data.jobId, params.data.chapterIndex, req, res);
  },
);

async function sendArchive(
  jobId: string,
  chapterIndex: number | undefined,
  req: Request,
  res: Response,
): Promise<void> {
  const job = getDownloadJob(jobId);
  if (!job) {
    res.status(404).json({ error: "Không tìm thấy tác vụ." });
    return;
  }
  if (job.status !== "completed") {
    res.status(409).json({ error: "ZIP chưa sẵn sàng." });
    return;
  }

  let result: { archive: import("archiver").Archiver; fileName: string } | null;
  try {
    result = await createArchive(jobId, chapterIndex);
  } catch (error) {
    req.log.error({ err: error, jobId }, "Failed to build nested ZIP archive");
    res.status(500).json({ error: "Không thể tạo tệp ZIP." });
    return;
  }

  if (!result) {
    res.status(404).json({ error: "Không tìm thấy chương đã tải thành công." });
    return;
  }

  res.attachment(result.fileName);
  res.type("application/zip");
  result.archive.on("error", (error) => {
    req.log.error({ err: error, jobId }, "ZIP archive stream failed");
    if (res.headersSent) {
      res.destroy(error);
    } else {
      res.status(500).json({ error: "Không thể tạo tệp ZIP." });
    }
  });
  result.archive.pipe(res);
  void result.archive.finalize().catch((error: unknown) => {
    req.log.error({ err: error, jobId }, "ZIP archive finalization failed");
    if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined);
  });
}

export default router;
