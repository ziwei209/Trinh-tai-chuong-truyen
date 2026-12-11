import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import {
  useCancelDownload,
  useDownloadArchive,
  useDownloadChapterArchive,
  useGetDownloadJob,
  useHealthCheck,
  useResolveChapterLink,
  useStartDownload,
  getGetDownloadJobQueryKey,
  getDownloadArchiveQueryKey,
  getDownloadChapterArchiveQueryKey,
} from '@workspace/api-client-react';
import type { DownloadJob } from '@workspace/api-client-react';
import {
  isHttpUrl,
  suggestChapterTitleFromUrl,
  suggestSeriesTitleFromUrl,
} from '@/lib/chapter-names';
import {
  Archive,
  ArrowDownToLine,
  Check,
  CircleAlert,
  CircleCheck,
  Clock3,
  FileArchive,
  Link2,
  LoaderCircle,
  Plus,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();

type ChapterFormItem = { title: string; url: string; autoTitle: boolean };
type SeriesTitleSource = 'page' | 'url' | 'manual';

function Home() {
  const [series, setSeries] = useState('');
  const [seriesTitleSource, setSeriesTitleSource] = useState<SeriesTitleSource>('url');
  const [chapters, setChapters] = useState<ChapterFormItem[]>([{ title: '', url: '', autoTitle: true }]);
  const [jobId, setJobId] = useState(() => localStorage.getItem('chapter-zip-job') ?? '');
  const [formError, setFormError] = useState('');
  const [metadataStatus, setMetadataStatus] = useState<'idle' | 'waiting' | 'loading'>('idle');
  const primaryUrl = chapters.find((chapter) => chapter.url.trim())?.url.trim() ?? '';
  const primaryUrlRef = useRef(primaryUrl);
  const seriesValueRef = useRef(series);
  const automaticSeriesValue = useRef('');
  const resolvedPrimaryUrl = useRef('');
  const resolveRequestId = useRef(0);
  primaryUrlRef.current = primaryUrl;
  seriesValueRef.current = series;
  const { data: health, isLoading: healthLoading, isError: healthError } = useHealthCheck({
    query: { refetchInterval: 30000 },
  });
  const resolveChapterLink = useResolveChapterLink();
  const startDownload = useStartDownload();
  const cancelDownload = useCancelDownload();
  const { data: job, isLoading: jobLoading, isError: jobError, refetch } = useGetDownloadJob(jobId, {
    query: {
      queryKey: getGetDownloadJobQueryKey(jobId),
      enabled: !!jobId,
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === 'queued' || status === 'running' ? 1600 : false;
      },
    },
  });

  useEffect(() => {
    if (jobId) localStorage.setItem('chapter-zip-job', jobId);
    else localStorage.removeItem('chapter-zip-job');
  }, [jobId]);

  useEffect(() => {
    if (!isHttpUrl(primaryUrl)) {
      setMetadataStatus('idle');
      return;
    }
    if (resolvedPrimaryUrl.current === primaryUrl) return;

    const requestId = ++resolveRequestId.current;
    setMetadataStatus('waiting');
    const timeout = window.setTimeout(() => {
      if (primaryUrlRef.current !== primaryUrl) return;
      resolvedPrimaryUrl.current = primaryUrl;
      setMetadataStatus('loading');
      resolveChapterLink.mutate({ data: { url: primaryUrl } }, {
        onSuccess: (metadata) => {
          if (requestId !== resolveRequestId.current || primaryUrlRef.current !== primaryUrl) return;
          const previousAutomaticTitle = automaticSeriesValue.current;
          const canReplaceTitle =
            !seriesValueRef.current.trim() || seriesValueRef.current === previousAutomaticTitle;
          automaticSeriesValue.current = metadata.seriesTitle;
          if (canReplaceTitle) {
            setSeries(metadata.seriesTitle);
            setSeriesTitleSource(metadata.seriesTitleSource);
          }
          setChapters((current) => current.map((chapter) =>
            chapter.url.trim() === primaryUrl && chapter.autoTitle
              ? { ...chapter, title: metadata.chapterTitle }
              : chapter,
          ));
          setMetadataStatus('idle');
        },
        onError: () => {
          if (requestId !== resolveRequestId.current || primaryUrlRef.current !== primaryUrl) return;
          setSeriesTitleSource('url');
          setMetadataStatus('idle');
        },
      });
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [primaryUrl]);

  const addChapter = () => {
    if (chapters.length < 20) setChapters((current) => [...current, { title: '', url: '', autoTitle: true }]);
  };
  const removeChapter = (index: number) => {
    setChapters((current) => current.length > 1 ? current.filter((_, item) => item !== index) : current);
  };
  const updateChapter = (index: number, key: 'title' | 'url', value: string) => {
    if (key === 'title') {
      setChapters((current) => current.map((chapter, item) => item === index
        ? { ...chapter, title: value, autoTitle: !value.trim() }
        : chapter,
      ));
      return;
    }

    const updated = chapters.map((chapter, item) => {
      if (item !== index) return chapter;
      return {
        ...chapter,
        url: value,
        ...(chapter.autoTitle ? { title: suggestChapterTitleFromUrl(value) } : {}),
      };
    });
    const previousPrimaryUrl = chapters.find((chapter) => chapter.url.trim())?.url.trim() ?? '';
    const nextPrimaryUrl = updated.find((chapter) => chapter.url.trim())?.url.trim() ?? '';
    if (previousPrimaryUrl !== nextPrimaryUrl) {
      resolvedPrimaryUrl.current = '';
      resolveRequestId.current += 1;
      const fallback = suggestSeriesTitleFromUrl(nextPrimaryUrl);
      if (!seriesValueRef.current.trim() || seriesValueRef.current === automaticSeriesValue.current) {
        automaticSeriesValue.current = fallback;
        setSeries(fallback);
        setSeriesTitleSource('url');
      }
      setMetadataStatus(isHttpUrl(nextPrimaryUrl) ? 'waiting' : 'idle');
    }
    setChapters(updated);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    const autoTitle = automaticSeriesValue.current || suggestSeriesTitleFromUrl(primaryUrl);
    const title = series.trim() || autoTitle;
    if (!series.trim() && title) {
      setSeries(title);
      setSeriesTitleSource('url');
    }
    const prepared = chapters.map((chapter, index) => ({
      ...(chapter.title.trim() ? { title: chapter.title.trim() } : { title: `Chương ${index + 1}` }),
      url: chapter.url.trim(),
    }));
    if (!title || title.length > 80) {
      setFormError('Tên bộ truyện cần có từ 1 đến 80 ký tự.');
      return;
    }
    if (prepared.some((chapter) => {
      try { const url = new URL(chapter.url); return !['http:', 'https:'].includes(url.protocol); }
      catch { return true; }
    })) {
      setFormError('Vui lòng nhập URL hợp lệ, bắt đầu bằng http:// hoặc https:// cho mỗi chương.');
      return;
    }
    if (prepared.length > 20) {
      setFormError('Mỗi lượt tải có thể xử lý tối đa 20 chương.');
      return;
    }
    startDownload.mutate({ data: { title, chapters: prepared } }, {
      onSuccess: (result) => setJobId(result.jobId),
      onError: (error) => setFormError(error.message || 'Chưa thể bắt đầu tải. Hãy kiểm tra đường dẫn và thử lại.'),
    });
  };

  const active = job?.status === 'queued' || job?.status === 'running';
  const statusText: Record<string, string> = {
    queued: 'Đang chờ xử lý',
    running: 'Đang tải ảnh',
    completed: 'Đã hoàn tất',
    failed: 'Có lỗi xảy ra',
    cancelled: 'Đã dừng',
  };

  return (
    <div className="page-shell grain">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
        <a href="/" className="flex items-center gap-3" data-testid="link-home">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#245c49] text-[#f7f1e5]">
            <Archive size={19} strokeWidth={1.8} />
          </span>
          <span className="leading-tight">
            <span className="block text-[17px] font-bold tracking-[-.04em]">chapter<span className="text-[#d66b4d]">zip</span></span>
            <span className="block text-[10px] font-semibold uppercase tracking-[.18em] text-[#858579]">Lưu chương truyện</span>
          </span>
        </a>
        <div className="flex items-center gap-2 rounded-full border border-[#dfdacd] bg-[#f9f6ee] px-3 py-2 text-xs text-[#68726b]" data-testid="status-server">
          <span className={`h-2 w-2 rounded-full ${healthLoading ? 'bg-[#c6a35e]' : healthError ? 'bg-[#c95745]' : 'bg-[#418363]'}`} />
          {healthLoading ? 'Đang kết nối' : healthError || !health ? 'Máy chủ tạm gián đoạn' : 'Máy chủ sẵn sàng'}
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-8 px-5 pb-16 pt-7 sm:px-8 lg:grid-cols-[.92fr_1.08fr] lg:gap-12 lg:pt-12">
        <section className="fade-up">
          <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-[#d8dfd3] bg-[#e9eee5] px-3 py-1.5 text-[11px] font-bold uppercase tracking-[.14em] text-[#35694e]">
            <Sparkles size={13} /> Công cụ lưu trữ cá nhân
          </div>
          <h1 className="serif max-w-xl text-[clamp(3.2rem,7vw,5.7rem)] leading-[.97] tracking-[-.055em] text-[#222d2c]">
            Chương truyện,<br /><span className="text-[#d66b4d]">gói gọn</span> một lần.
          </h1>
          <p className="mt-6 max-w-md text-[15px] leading-7 text-[#69716a]">
            Lưu ảnh từ trang chương công khai thành ZIP gọn gàng. Thêm nhiều chương, theo dõi tiến độ và tải về khi sẵn sàng.
          </p>
          <div className="mt-8 flex flex-wrap gap-5 border-t border-[#ded9cc] pt-5 text-xs text-[#71766f]">
            <span className="flex items-center gap-2"><ShieldCheck size={15} className="text-[#42775a]" /> Chỉ dùng nội dung bạn có quyền lưu</span>
            <span className="flex items-center gap-2"><Clock3 size={15} className="text-[#42775a]" /> Tối đa 20 chương mỗi lượt</span>
          </div>

          <form onSubmit={submit} className="mt-10 rounded-[1.35rem] border border-[#dfdacd] bg-[#fbf9f3] p-5 shadow-[0_18px_50px_rgba(60,55,40,.06)] sm:p-7" data-testid="form-download">
            <div className="mb-6 flex items-start justify-between">
              <div>
                <p className="mono text-[10px] uppercase tracking-[.18em] text-[#9a9b8e]">01 / Tạo gói lưu trữ</p>
                <h2 className="mt-2 text-xl font-bold tracking-[-.03em]">Thông tin bộ truyện</h2>
              </div>
              <span className="serif text-3xl text-[#d9d4c8]">01</span>
            </div>
            <label className="mb-2 block text-xs font-bold text-[#46504a]" htmlFor="series-title">Tên bộ truyện</label>
            <input
              id="series-title" value={series} onChange={(event) => {
                setSeries(event.target.value);
                setSeriesTitleSource('manual');
              }}
              maxLength={80} placeholder="Ví dụ: Hành trình phía chân trời"
              className="focus-ring h-12 w-full rounded-lg border border-[#ded9cc] bg-[#f7f4ec] px-4 text-sm text-[#26312e] placeholder:text-[#a6a69c]"
              data-testid="input-series-title"
            />
            <p className="mt-1.5 min-h-4 text-[10px] text-[#898b80]" aria-live="polite">
              {metadataStatus !== 'idle'
                ? 'Đang nhận diện tên truyện từ link...'
                : seriesTitleSource === 'page'
                  ? 'Đã lấy tên từ trang truyện; bạn có thể sửa.'
                  : seriesTitleSource === 'url'
                    ? primaryUrl
                      ? 'Tên truyện được gợi ý từ link; bạn có thể sửa.'
                      : 'Dán link chương để tự nhận diện tên truyện.'
                    : 'Tên này sẽ dùng để đặt tên tệp ZIP.'}
            </p>
            <div className="mb-2 mt-6 flex items-center justify-between">
              <label className="text-xs font-bold text-[#46504a]">Đường dẫn chương</label>
              <span className="mono text-[10px] text-[#9a9b8e]">{chapters.length} / 20</span>
            </div>
            <div className="space-y-3">
              {chapters.map((chapter, index) => (
                <div key={index} className="group rounded-xl border border-[#e4dfd4] bg-[#f7f4ec] p-3.5" data-testid={`chapter-input-${index}`}>
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="mono text-[10px] uppercase tracking-[.12em] text-[#9a9b8e]">Chương {String(index + 1).padStart(2, '0')}</span>
                    <button type="button" onClick={() => removeChapter(index)} disabled={chapters.length === 1}
                      className="focus-ring rounded-md p-1 text-[#a09e92] transition hover:bg-[#eee9df] hover:text-[#c45e48] disabled:cursor-not-allowed disabled:opacity-30"
                      aria-label={`Xóa chương ${index + 1}`} data-testid={`button-remove-chapter-${index}`}>
                      <X size={15} />
                    </button>
                  </div>
                  <input value={chapter.title} onChange={(event) => updateChapter(index, 'title', event.target.value)}
                    maxLength={120} placeholder="Tự lấy từ phần cuối link, có thể sửa"
                    className="mb-2 h-9 w-full border-b border-[#e3ded2] bg-transparent px-1 text-xs outline-none placeholder:text-[#aaa99f] focus:border-[#6b9478]"
                    aria-label={`Tên chương ${index + 1}`} data-testid={`input-chapter-title-${index}`} />
                  <div className="flex items-center gap-2">
                    <Link2 size={14} className="shrink-0 text-[#8d958c]" />
                    <input type="url" value={chapter.url} onChange={(event) => updateChapter(index, 'url', event.target.value)}
                      placeholder="https://ten-trang-truyen.vn/chuong-..."
                      className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[#aaa99f]"
                      aria-label={`Đường dẫn chương ${index + 1}`} data-testid={`input-chapter-url-${index}`} />
                  </div>
                </div>
              ))}
            </div>
            <button type="button" onClick={addChapter} disabled={chapters.length >= 20}
              className="focus-ring mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[#c9c8b9] py-3 text-xs font-semibold text-[#4b765d] transition hover:border-[#4b765d] hover:bg-[#f1f2e9] disabled:opacity-40"
              data-testid="button-add-chapter">
              <Plus size={15} /> Thêm chương
            </button>
            {formError && <div className="mt-4 flex gap-2 rounded-lg bg-[#f8e9e4] px-3.5 py-3 text-xs leading-5 text-[#9d4235]" role="alert" data-testid="alert-form-error"><CircleAlert size={16} className="mt-0.5 shrink-0" />{formError}</div>}
            {startDownload.isPending || metadataStatus !== 'idle' ? (
              <button disabled className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#245c49] text-sm font-bold text-white opacity-80" data-testid="button-start-download">
                <LoaderCircle className="animate-spin" size={17} />
                {startDownload.isPending ? 'Đang khởi tạo...' : 'Đang nhận diện tên truyện...'}
              </button>
            ) : (
              <button type="submit" className="focus-ring mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#245c49] text-sm font-bold text-[#fbf9f3] shadow-[0_5px_0_#194535] transition hover:bg-[#2d6b55] active:translate-y-[2px] active:shadow-[0_3px_0_#194535]"
                data-testid="button-start-download">
                <Archive size={17} /> Bắt đầu tải chương
              </button>
            )}
            <p className="mt-3 text-center text-[10px] leading-5 text-[#98998e]">Chỉ tải nội dung công khai mà bạn sở hữu hoặc được phép lưu trữ.</p>
          </form>
        </section>

        <section className="fade-up-late min-w-0 lg:pt-14">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <p className="mono text-[10px] uppercase tracking-[.18em] text-[#9a9b8e]">02 / Tiến trình</p>
              <h2 className="serif mt-2 text-3xl tracking-[-.04em]">Bàn tải xuống</h2>
            </div>
            <div className="mono rounded-md border border-[#ded9cc] bg-[#f9f6ee] px-2.5 py-1.5 text-[10px] text-[#8c8d81]">LIVE</div>
          </div>
          {!jobId && (
            <div className="relative flex min-h-[440px] flex-col items-center justify-center overflow-hidden rounded-[1.35rem] border border-[#ded9cc] bg-[#ece8dc] px-7 text-center" data-testid="state-empty">
              <div className="absolute left-0 top-0 h-full w-1.5 bg-[#c8c7b5]" />
              <div className="mb-6 grid h-20 w-20 place-items-center rounded-[1.65rem] border border-[#d5d0c2] bg-[#f4f0e6] text-[#69806d]">
                <FileArchive size={34} strokeWidth={1.3} />
              </div>
              <p className="mono text-[10px] uppercase tracking-[.18em] text-[#9b9a8c]">Chưa có phiên tải</p>
              <h3 className="serif mt-3 text-2xl text-[#34403a]">Một chương đang chờ bạn</h3>
              <p className="mt-2 max-w-xs text-sm leading-6 text-[#74776d]">Nhập tên truyện và đường dẫn chương để bắt đầu tạo gói ZIP của riêng bạn.</p>
              <div className="mt-8 flex gap-1.5" aria-hidden="true">{[20, 32, 24, 40, 27, 35, 19, 29].map((height, i) => <span key={i} className="w-1.5 rounded-full bg-[#c9c8b9]" style={{ height }} />)}</div>
            </div>
          )}
          {jobId && jobLoading && (
            <div className="min-h-[440px] rounded-[1.35rem] border border-[#ded9cc] bg-[#fbf9f3] p-7" data-testid="state-job-loading">
              <div className="h-4 w-28 animate-pulse rounded bg-[#e7e2d7]" />
              <div className="mt-5 h-8 w-2/3 animate-pulse rounded bg-[#e7e2d7]" />
              <div className="mt-8 h-3 w-full animate-pulse rounded bg-[#e7e2d7]" />
              <div className="mt-10 space-y-4">{[1, 2, 3].map((item) => <div key={item} className="h-16 animate-pulse rounded-xl bg-[#f0ede4]" />)}</div>
            </div>
          )}
          {jobId && jobError && (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-[1.35rem] border border-[#e4c8bf] bg-[#fbf1ec] p-8 text-center" data-testid="state-job-error">
              <CircleAlert size={30} className="text-[#c45e48]" />
              <h3 className="mt-4 font-bold">Không tải được tiến trình</h3>
              <p className="mt-2 text-sm text-[#77766e]">Có thể kết nối đã gián đoạn. Hãy thử tải lại trạng thái công việc.</p>
              <button onClick={() => refetch()} className="focus-ring mt-5 rounded-lg bg-[#245c49] px-4 py-2.5 text-xs font-bold text-white" data-testid="button-retry-job">Thử lại</button>
            </div>
          )}
          {jobId && job && <JobPanel job={job} active={!!active} cancelling={cancelDownload.isPending} onCancel={() => cancelDownload.mutate({ jobId })} statusText={statusText[job.status] ?? 'Đang xử lý'} />}

          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-[#ded9cc] bg-[#f9f6ee] p-4">
              <p className="mono text-[9px] uppercase tracking-[.16em] text-[#99998e]">Định dạng</p>
              <p className="mt-2 flex items-center gap-2 text-xs font-semibold text-[#4c554e]"><FileArchive size={14} className="text-[#4e795d]" /> ZIP lưu trữ</p>
            </div>
            <div className="rounded-xl border border-[#ded9cc] bg-[#f9f6ee] p-4">
              <p className="mono text-[9px] uppercase tracking-[.16em] text-[#99998e]">Xử lý</p>
              <p className="mt-2 flex items-center gap-2 text-xs font-semibold text-[#4c554e]"><Check size={14} className="text-[#4e795d]" /> Tự động theo chương</p>
            </div>
          </div>
        </section>
      </main>
      <footer className="mx-auto flex max-w-7xl flex-col gap-2 border-t border-[#ded9cc] px-5 py-5 text-[10px] leading-5 text-[#85867b] sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <span>Chapter Zip · Công cụ cá nhân hóa việc lưu trữ truyện</span>
        <span>Tôn trọng bản quyền. Không vượt qua tường phí hoặc biện pháp bảo vệ truy cập.</span>
      </footer>
    </div>
  );
}

function JobPanel({ job, active, cancelling, onCancel, statusText }: {
  job: DownloadJob;
  active: boolean;
  cancelling: boolean;
  onCancel: () => void;
  statusText: string;
}) {
  const [archiveError, setArchiveError] = useState('');
  const archive = useDownloadArchive(job.id, {
    query: { queryKey: getDownloadArchiveQueryKey(job.id), enabled: false },
  });
  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
  };
  const downloadAll = async () => {
    setArchiveError('');
    try {
      const result = await archive.refetch();
      if (!result.data) throw new Error('empty');
      saveBlob(result.data, `${safeFilename(job.title)}_full_chap.zip`);
    } catch {
      setArchiveError('Chưa thể tải gói ZIP. Vui lòng thử lại sau.');
    }
  };
  const finished = job.status === 'completed';
  return (
    <div className="overflow-hidden rounded-[1.35rem] border border-[#ded9cc] bg-[#fbf9f3] shadow-[0_18px_50px_rgba(60,55,40,.06)]" data-testid="panel-download-job">
      <div className="border-b border-[#e7e2d7] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${finished ? 'bg-[#e5eee4] text-[#41704e]' : job.status === 'failed' ? 'bg-[#f8e7e2] text-[#a74538]' : job.status === 'cancelled' ? 'bg-[#ece9df] text-[#77766d]' : 'bg-[#f2ead4] text-[#927139]'}`} data-testid="status-job">
                {active && <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
                {statusText}
              </span>
              <span className="mono text-[10px] text-[#a1a092]">#{job.id.slice(0, 8)}</span>
            </div>
            <h3 className="mt-3 truncate text-xl font-bold tracking-[-.03em] text-[#2e3935]" data-testid="text-job-title">{job.title}</h3>
            <p className="mt-1 text-xs text-[#8a8c81]">{job.totalChapters} chương · {job.totalImages} ảnh đã tìm thấy</p>
          </div>
          {active && (
            <button onClick={onCancel} disabled={cancelling} className="focus-ring flex shrink-0 items-center gap-1.5 rounded-lg border border-[#e4c8bf] px-3 py-2 text-xs font-semibold text-[#a34f40] transition hover:bg-[#fbefeb] disabled:opacity-50" data-testid="button-cancel-job">
              {cancelling ? <LoaderCircle size={14} className="animate-spin" /> : <X size={14} />} Dừng
            </button>
          )}
        </div>
        <div className="mt-6 flex items-end justify-between">
          <span className="mono text-[10px] uppercase tracking-[.14em] text-[#99998e]">Tiến độ tổng thể</span>
          <span className="mono text-lg font-medium text-[#245c49]" data-testid="text-job-progress">{Math.round(job.progress)}<small className="text-xs">%</small></span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#e9e5da]" role="progressbar" aria-valuenow={job.progress} aria-valuemin={0} aria-valuemax={100} data-testid="progress-job">
          <div className="progress-fill h-full rounded-full bg-[#438263]" style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }} />
        </div>
        {job.error && <p className="mt-3 rounded-lg bg-[#f8e9e4] p-3 text-xs leading-5 text-[#994638]" data-testid="text-job-error">{job.error}</p>}
      </div>
      <div className="p-5 sm:p-6">
        <div className="mb-3 flex items-center justify-between">
          <h4 className="text-xs font-bold text-[#515b54]">Các chương trong gói</h4>
          <span className="mono text-[10px] text-[#a1a092]">{job.chapters.filter((chapter) => chapter.status === 'completed').length} / {job.totalChapters} xong</span>
        </div>
        <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1">
          {job.chapters.map((chapter) => (
            <ChapterRow key={chapter.index} jobId={job.id} seriesTitle={job.title} chapter={chapter} />
          ))}
        </div>
        {archiveError && <p className="mt-3 text-xs text-[#a74538]" role="alert" data-testid="text-archive-error">{archiveError}</p>}
        <button onClick={downloadAll} disabled={!finished || archive.isFetching}
          className="focus-ring mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#245c49] text-xs font-bold text-[#fbf9f3] transition hover:bg-[#2d6b55] disabled:cursor-not-allowed disabled:bg-[#d3d4c9] disabled:text-[#888b80]"
          data-testid="button-download-all">
          {archive.isFetching ? <LoaderCircle size={15} className="animate-spin" /> : <ArrowDownToLine size={16} />}
          {archive.isFetching ? 'Đang chuẩn bị ZIP...' : 'Tải toàn bộ chương (.ZIP)'}
        </button>
        {!finished && <p className="mt-2 text-center text-[10px] text-[#a09f94]">Gói ZIP sẽ sẵn sàng sau khi tất cả chương hoàn tất.</p>}
      </div>
    </div>
  );
}

function ChapterRow({ jobId, seriesTitle, chapter }: {
  jobId: string;
  seriesTitle: string;
  chapter: DownloadJob['chapters'][number];
}) {
  const [error, setError] = useState(false);
  const archive = useDownloadChapterArchive(jobId, chapter.index, {
    query: { queryKey: getDownloadChapterArchiveQueryKey(jobId, chapter.index), enabled: false },
  });
  const isDone = chapter.status === 'completed';
  const isRunning = chapter.status === 'running';
  const download = async () => {
    setError(false);
    try {
      const result = await archive.refetch();
      if (!result.data) throw new Error('empty');
      const blobUrl = URL.createObjectURL(result.data);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = `${safeFilename(seriesTitle)}_chap${chapter.index + 1}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1200);
    } catch { setError(true); }
  };
  const badge = isDone ? 'Hoàn tất' : isRunning ? 'Đang tải' : chapter.status === 'failed' ? 'Thất bại' : 'Đang chờ';
  return (
    <div className="flex items-center gap-3 rounded-xl border border-[#e9e5da] bg-[#f8f6ef] px-3.5 py-3" data-testid={`row-chapter-${chapter.index}`}>
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${isDone ? 'bg-[#e4eee3] text-[#447951]' : chapter.status === 'failed' ? 'bg-[#f8e8e3] text-[#b14f3e]' : 'bg-[#eeece3] text-[#898c7f]'}`}>
        {isDone ? <CircleCheck size={16} /> : isRunning ? <LoaderCircle size={15} className="animate-spin" /> : chapter.status === 'failed' ? <CircleAlert size={15} /> : <Clock3 size={15} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold text-[#46504a]" data-testid={`text-chapter-title-${chapter.index}`}>{chapter.title || `Chương ${chapter.index + 1}`}</p>
        <p className="mt-1 text-[10px] text-[#98998e]" data-testid={`status-chapter-${chapter.index}`}>
          {chapter.error || (isDone ? `${chapter.imageCount} ảnh · ${badge}` : badge)}
        </p>
      </div>
      {isDone && <button onClick={download} disabled={archive.isFetching} className="focus-ring flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-2 text-[10px] font-bold text-[#3c7555] hover:bg-[#e7eee4] disabled:opacity-50" data-testid={`button-download-chapter-${chapter.index}`}>
        {archive.isFetching ? <LoaderCircle size={13} className="animate-spin" /> : <ArrowDownToLine size={13} />} ZIP
      </button>}
      {error && <span className="text-[10px] text-[#ae4d3d]" data-testid={`text-chapter-download-error-${chapter.index}`}>Lỗi tải ZIP</span>}
    </div>
  );
}

function safeFilename(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'chapter-zip';
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
