import { lookup } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ipaddr from "ipaddr.js";
import { ZipArchive, type Archiver } from "archiver";
import { chromium, type APIRequestContext, type BrowserContext } from "playwright";
import { logger } from "./logger";

const MAX_ACTIVE_JOBS = 1;
const MAX_CHAPTERS = 20;
const MAX_IMAGES_PER_CHAPTER = 350;
const MAX_IMAGE_BYTES = 18 * 1024 * 1024;
const MAX_JOB_BYTES = 300 * 1024 * 1024;
const JOB_RETENTION_MS = 60 * 60 * 1000;
const DOWNLOAD_ROOT = path.join(tmpdir(), "chapter-zip");

type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
type ChapterStatus = "queued" | "running" | "completed" | "failed";

export interface ChapterInput {
  title?: string;
  url: string;
}

interface ChapterJob {
  index: number;
  title: string;
  url: string;
  status: ChapterStatus;
  imageCount: number;
  error: string | null;
  directory: string;
}

interface DownloadJob {
  id: string;
  title: string;
  status: JobStatus;
  progress: number;
  currentChapterIndex: number | null;
  totalImages: number;
  totalBytes: number;
  error: string | null;
  chapters: ChapterJob[];
  directory: string;
  cancelRequested: boolean;
  activeContext?: BrowserContext;
}

export interface PublicChapterJob {
  index: number;
  title: string;
  url: string;
  status: ChapterStatus;
  imageCount: number;
  error: string | null;
}

export interface PublicDownloadJob {
  id: string;
  title: string;
  status: JobStatus;
  progress: number;
  currentChapterIndex: number | null;
  totalChapters: number;
  totalImages: number;
  error: string | null;
  chapters: PublicChapterJob[];
}

const jobs = new Map<string, DownloadJob>();
const dnsCache = new Map<string, { expiresAt: number; addresses: string[] }>();
let activeJobs = 0;

function cleanLabel(value: string, fallback: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 72);
  return !cleaned || cleaned === "." || cleaned === ".." ? fallback : cleaned;
}

function isPublicAddress(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address);
    return parsed.range() === "unicast";
  } catch {
    return false;
  }
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Link chương không hợp lệ.");
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password
  ) {
    throw new Error("Chỉ hỗ trợ liên kết HTTP hoặc HTTPS công khai.");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Không thể tải địa chỉ mạng riêng.");
  }

  if (ipaddr.isValid(hostname)) {
    if (!isPublicAddress(hostname)) {
      throw new Error("Không thể tải địa chỉ mạng riêng.");
    }
    return url;
  }

  const cached = dnsCache.get(hostname);
  let addresses: string[];
  if (cached && cached.expiresAt > Date.now()) {
    addresses = cached.addresses;
  } else {
    try {
      addresses = (await lookup(hostname, { all: true, verbatim: true })).map(
        (entry) => entry.address,
      );
    } catch {
      throw new Error("Không thể phân giải tên miền của liên kết.");
    }
    if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
      throw new Error("Tên miền trỏ tới địa chỉ mạng riêng nên đã bị chặn.");
    }
    dnsCache.set(hostname, {
      addresses,
      expiresAt: Date.now() + 60_000,
    });
  }

  return url;
}

function publicSnapshot(job: DownloadJob): PublicDownloadJob {
  return {
    id: job.id,
    title: job.title,
    status: job.status,
    progress: job.progress,
    currentChapterIndex: job.currentChapterIndex,
    totalChapters: job.chapters.length,
    totalImages: job.totalImages,
    error: job.error,
    chapters: job.chapters.map(({ directory: _directory, ...chapter }) => chapter),
  };
}

function isCancelled(job: DownloadJob): boolean {
  return job.cancelRequested || job.status === "cancelled";
}

function updateProgress(job: DownloadJob, chapterIndex: number, chapterRatio: number): void {
  const ratio = Math.max(0, Math.min(1, chapterRatio));
  job.progress = Math.min(
    99,
    Math.floor(((chapterIndex + ratio) / job.chapters.length) * 100),
  );
}

function extensionForMime(mimeType: string): string | null {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase();
  const extensions: Record<string, string> = {
    "image/avif": ".avif",
    "image/bmp": ".bmp",
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/svg+xml": ".svg",
    "image/webp": ".webp",
  };
  return normalized ? (extensions[normalized] ?? null) : null;
}

async function fetchRemoteImage(
  request: APIRequestContext,
  imageUrl: string,
  referrer: string,
): Promise<{ bytes: Buffer; extension: string }> {
  let nextUrl = imageUrl;

  for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
    const url = await assertPublicHttpUrl(nextUrl);
    const response = await request.get(url.toString(), {
      timeout: 25_000,
      maxRedirects: 0,
      headers: {
        referer: referrer,
      },
    });

    try {
      if ([301, 302, 303, 307, 308].includes(response.status())) {
        const location = (await response.headers()).location;
        if (!location || redirectCount === 5) {
          throw new Error("Ảnh chuyển hướng quá nhiều lần.");
        }
        nextUrl = new URL(location, url).toString();
        continue;
      }

      if (!response.ok()) {
        throw new Error(`Máy chủ ảnh trả về HTTP ${response.status()}.`);
      }

      const headers = await response.headers();
      const mimeType = headers["content-type"] ?? "";
      const extension = extensionForMime(mimeType);
      if (!extension) {
        throw new Error("Tệp trả về không phải ảnh raster được hỗ trợ.");
      }
      const sizeHeader = Number(headers["content-length"] ?? "0");
      if (sizeHeader > MAX_IMAGE_BYTES) {
        throw new Error("Ảnh vượt quá giới hạn 18 MB.");
      }

      const bytes = await response.body();
      if (bytes.length > MAX_IMAGE_BYTES) {
        throw new Error("Ảnh vượt quá giới hạn 18 MB.");
      }
      return { bytes, extension };
    } finally {
      await response.dispose();
    }
  }

  throw new Error("Không thể tải ảnh sau nhiều lần chuyển hướng.");
}

async function readInlineImage(
  context: BrowserContext,
  imageUrl: string,
): Promise<{ bytes: Buffer; extension: string } | null> {
  const result = await context.pages()[0]?.evaluate(
    async ({ source, maxBytes }) => {
      try {
        const response = await fetch(source);
        if (!response.ok) return null;
        const blob = await response.blob();
        if (blob.size > maxBytes || !blob.type.startsWith("image/")) return null;
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        return { dataUrl, mimeType: blob.type };
      } catch {
        return null;
      }
    },
    { source: imageUrl, maxBytes: MAX_IMAGE_BYTES },
  );

  if (!result) return null;
  const extension = extensionForMime(result.mimeType);
  const base64 = result.dataUrl.split(",")[1];
  if (!extension || !base64) return null;
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_IMAGE_BYTES) return null;
  return { bytes, extension };
}

async function collectImageSources(context: BrowserContext): Promise<string[]> {
  const page = context.pages()[0];
  if (!page) return [];

  return page.evaluate(() => {
    const sources: string[] = [];
    for (const image of Array.from(document.images)) {
      const style = window.getComputedStyle(image);
      const lazySource = [
        "data-src",
        "data-lazy-src",
        "data-original",
        "data-original-src",
        "data-url",
      ]
        .map((attribute) => image.getAttribute(attribute))
        .find(Boolean);
      const lazySet = image.getAttribute("data-lazy-srcset") ?? image.getAttribute("data-srcset");
      const largestLazySource = lazySet
        ?.split(",")
        .map((candidate) => candidate.trim().split(/\s+/)[0])
        .filter(Boolean)
        .at(-1);
      const source = image.currentSrc || lazySource || largestLazySource || image.src;
      if (
        !source ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        (image.complete &&
          image.naturalWidth > 0 &&
          (image.naturalWidth < 80 || image.naturalHeight < 80))
      ) {
        continue;
      }
      sources.push(source);
    }

    for (const element of Array.from(
      document.querySelectorAll<HTMLElement>('[style*="background"]'),
    )) {
      const style = window.getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        bounds.width < 120 ||
        bounds.height < 120
      ) {
        continue;
      }
      for (const match of style.backgroundImage.matchAll(/url\(["']?(.*?)["']?\)/g)) {
        if (match[1]) sources.push(match[1]);
      }
    }

    return [...new Set(sources)];
  });
}

async function saveChapterImages(job: DownloadJob, chapter: ChapterJob): Promise<void> {
  const replitChromium = "/repl/tools/bin/chromium";
  const browser = await chromium.launch({
    ...(existsSync(replitChromium) ? { executablePath: replitChromium } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const context = await browser.newContext({
      acceptDownloads: false,
      viewport: { width: 1280, height: 900 },
      locale: "vi-VN",
    });
    job.activeContext = context;
    const page = await context.newPage();
    let requestCount = 0;

    await page.route("**/*", async (route) => {
      const requestUrl = route.request().url();
      requestCount += 1;
      if (requestCount > 1_500) {
        await route.abort("blockedbyclient");
        return;
      }
      if (/^(data|blob|about):/i.test(requestUrl)) {
        await route.continue();
        return;
      }
      try {
        await assertPublicHttpUrl(requestUrl);
        await route.continue();
      } catch {
        await route.abort("blockedbyclient");
      }
    });

    await assertPublicHttpUrl(chapter.url);
    await page.goto(chapter.url, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });

    let previousHeight = 0;
    let stableBottomSteps = 0;
    for (let step = 0; step < 50 && !isCancelled(job); step += 1) {
      const position = await page.evaluate(() => {
        window.scrollBy(0, Math.max(window.innerHeight * 0.8, 600));
        return {
          bottom: window.scrollY + window.innerHeight,
          height: document.documentElement.scrollHeight,
        };
      });
      await page.waitForTimeout(300);
      if (position.height === previousHeight && position.bottom >= position.height - 5) {
        stableBottomSteps += 1;
      } else {
        stableBottomSteps = 0;
      }
      previousHeight = position.height;
      if (stableBottomSteps >= 3) break;
    }
    await page.waitForTimeout(700);
    if (isCancelled(job)) throw new Error("Tác vụ đã được hủy.");

    const imageUrls = (await collectImageSources(context)).slice(
      0,
      MAX_IMAGES_PER_CHAPTER,
    );
    if (!imageUrls.length) {
      throw new Error("Không tìm thấy ảnh chương trên trang này.");
    }

    let savedBytes = 0;
    let skippedImages = 0;
    const savedSources = new Set<string>();
    for (const [imageIndex, imageUrl] of imageUrls.entries()) {
      if (isCancelled(job)) throw new Error("Tác vụ đã được hủy.");
      if (savedSources.has(imageUrl)) continue;
      savedSources.add(imageUrl);

      try {
        const image = /^(data|blob):/i.test(imageUrl)
          ? await readInlineImage(context, imageUrl)
          : await fetchRemoteImage(context.request, imageUrl, page.url());
        if (!image) {
          skippedImages += 1;
          continue;
        }
        savedBytes += image.bytes.length;
        if (savedBytes > MAX_JOB_BYTES || job.totalBytes + image.bytes.length > MAX_JOB_BYTES) {
          throw new Error("Tệp tải vượt quá giới hạn dung lượng của một tác vụ.");
        }

        const fileName = `${String(chapter.imageCount + 1).padStart(4, "0")}${image.extension}`;
        await writeFile(path.join(chapter.directory, fileName), image.bytes, {
          flag: "wx",
        });
        job.totalBytes += image.bytes.length;
        chapter.imageCount += 1;
        job.totalImages += 1;
      } catch (error) {
        if (isCancelled(job)) throw error;
        skippedImages += 1;
        logger.warn(
          { jobId: job.id, chapterIndex: chapter.index, imageIndex },
          "Skipping an image that could not be downloaded",
        );
      }

      updateProgress(job, chapter.index, (imageIndex + 1) / imageUrls.length);
      await page.waitForTimeout(100);
    }

    if (!chapter.imageCount) {
      throw new Error("Không tải được ảnh nào. Trang có thể giới hạn quyền truy cập.");
    }

    chapter.status = "completed";
    chapter.error =
      skippedImages > 0
        ? `Đã bỏ qua ${skippedImages} ảnh không tải được.`
        : imageUrls.length >= MAX_IMAGES_PER_CHAPTER
          ? `Đã dừng ở giới hạn ${MAX_IMAGES_PER_CHAPTER} ảnh cho mỗi chương.`
          : null;
  } finally {
    job.activeContext = undefined;
    await browser.close().catch(() => undefined);
  }
}

async function runJob(job: DownloadJob): Promise<void> {
  try {
    job.status = "running";
    for (const chapter of job.chapters) {
      if (isCancelled(job)) break;
      job.currentChapterIndex = chapter.index;
      chapter.status = "running";
      await mkdir(chapter.directory, { recursive: true });
      try {
        await saveChapterImages(job, chapter);
      } catch (error) {
        if (isCancelled(job)) break;
        chapter.status = "failed";
        chapter.error =
          error instanceof Error ? error.message : "Không thể tải chương này.";
        logger.warn(
          { jobId: job.id, chapterIndex: chapter.index, err: error },
          "Chapter download failed",
        );
      }
      if (chapterIsCompleted(chapter)) {
        updateProgress(job, chapter.index, 1);
      }
    }

    if (isCancelled(job)) {
      job.status = "cancelled";
      for (const chapter of job.chapters) {
        if (chapter.status === "queued" || chapter.status === "running") {
          chapter.status = "failed";
          chapter.error = "Tác vụ đã được hủy.";
        }
      }
      return;
    }

    job.currentChapterIndex = null;
    if (job.chapters.some((chapter) => chapter.status === "completed")) {
      job.status = "completed";
      job.progress = 100;
      if (job.chapters.some((chapter) => chapter.status === "failed")) {
        job.error = "Một số chương không tải được; các chương thành công vẫn có thể tải.";
      }
    } else {
      job.status = "failed";
      job.error = "Không tải được chương nào.";
    }
  } catch (error) {
    job.status = isCancelled(job) ? "cancelled" : "failed";
    job.error =
      error instanceof Error ? error.message : "Tác vụ tải truyện gặp lỗi.";
    logger.error({ jobId: job.id, err: error }, "Chapter download job failed");
  } finally {
    activeJobs = Math.max(0, activeJobs - 1);
    job.activeContext = undefined;
    const timer = setTimeout(() => {
      jobs.delete(job.id);
      void rm(job.directory, { recursive: true, force: true });
    }, JOB_RETENTION_MS);
    timer.unref();
  }
}

function chapterIsCompleted(chapter: ChapterJob): boolean {
  return chapter.status === "completed";
}

export async function createDownloadJob(
  title: string,
  chapterInputs: ChapterInput[],
): Promise<PublicDownloadJob | null> {
  if (activeJobs >= MAX_ACTIVE_JOBS) return null;
  activeJobs += 1;

  const id = randomUUID();
  const directory = path.join(DOWNLOAD_ROOT, id);
  const safeTitle = title.trim().slice(0, 80) || "truyen";
  const job: DownloadJob = {
    id,
    title: safeTitle,
    status: "queued",
    progress: 0,
    currentChapterIndex: null,
    totalImages: 0,
    totalBytes: 0,
    error: null,
    chapters: chapterInputs.slice(0, MAX_CHAPTERS).map((chapter, index) => ({
      index,
      title: chapter.title?.trim().slice(0, 80) || `Chương ${index + 1}`,
      url: chapter.url,
      status: "queued",
      imageCount: 0,
      error: null,
      directory: path.join(directory, `chapter-${String(index + 1).padStart(2, "0")}`),
    })),
    directory,
    cancelRequested: false,
  };

  jobs.set(id, job);
  try {
    await mkdir(directory, { recursive: true });
  } catch (error) {
    activeJobs = Math.max(0, activeJobs - 1);
    jobs.delete(id);
    throw error;
  }
  void runJob(job);
  return publicSnapshot(job);
}

export async function validateChapterUrls(chapters: ChapterInput[]): Promise<void> {
  for (const chapter of chapters) {
    await assertPublicHttpUrl(chapter.url);
  }
}

export function getDownloadJob(jobId: string): PublicDownloadJob | null {
  const job = jobs.get(jobId);
  return job ? publicSnapshot(job) : null;
}

export async function cancelDownloadJob(jobId: string): Promise<boolean> {
  const job = jobs.get(jobId);
  if (!job) return false;
  if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
    return true;
  }
  job.cancelRequested = true;
  job.status = "cancelled";
  await job.activeContext?.close().catch(() => undefined);
  return true;
}

async function createChapterZipBuffer(directory: string): Promise<Buffer> {
  const chapterArchive = new ZipArchive({
    zlib: { level: 6 },
  });
  const chunks: Buffer[] = [];
  chapterArchive.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  chapterArchive.directory(directory, false);
  await new Promise<void>((resolve, reject) => {
    chapterArchive.on("end", () => resolve());
    chapterArchive.on("error", reject);
    void chapterArchive.finalize();
  });
  return Buffer.concat(chunks);
}

export async function createArchive(
  jobId: string,
  chapterIndex?: number,
): Promise<{ archive: Archiver; fileName: string } | null> {
  const job = jobs.get(jobId);
  if (!job || job.status !== "completed") return null;

  const selectedChapters =
    chapterIndex === undefined
      ? job.chapters.filter((chapter) => chapter.status === "completed")
      : job.chapters.filter(
          (chapter) =>
            chapter.index === chapterIndex && chapter.status === "completed",
        );
  if (!selectedChapters.length) return null;

  const archive = new ZipArchive({
    zlib: { level: 6 },
  });
  const seriesName = cleanLabel(job.title, "truyen");

  if (chapterIndex === undefined) {
    // Full ZIP: mỗi chương là 1 file .zip riêng bên trong
    for (const chapter of selectedChapters) {
      const chapterName = cleanLabel(
        chapter.title,
        `chap${String(chapter.index + 1).padStart(2, "0")}`,
      );
      const chapterBuffer = await createChapterZipBuffer(chapter.directory);
      archive.append(chapterBuffer, { name: `${chapterName}.zip` });
    }
    return { archive, fileName: `${seriesName}_full_chap.zip` };
  }

  const chapter = selectedChapters[0];
  if (!chapter) return null;
  archive.directory(chapter.directory, false);
  return {
    archive,
    fileName: `${seriesName}_chap${String(chapter.index + 1).padStart(2, "0")}.zip`,
  };
}

export function getDownloadQueueStatus(): { busy: boolean } {
  return { busy: activeJobs >= MAX_ACTIVE_JOBS };
}
