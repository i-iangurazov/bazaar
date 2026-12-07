type PreparePhoto = <Result>(task: () => Promise<Result>) => Promise<Result>;

type StudioPhotoUpload = {
  run: (prepare: PreparePhoto, isCurrent: () => boolean) => Promise<void>;
  onError: (error: unknown) => void;
};

const maxActiveUploads = 2;

export const createStudioPhotoUploadQueue = () => {
  const uploads = new Map<string, StudioPhotoUpload & { started: boolean }>();
  let activeUploads = 0;
  let preparation = Promise.resolve();

  // Browser image conversion can require several full-size buffers, even for small uploads.
  const prepare: PreparePhoto = (task) => {
    const result = preparation.then(task);
    preparation = result.then(() => undefined, () => undefined);
    return result;
  };

  const startWaitingUploads = () => {
    for (const [id, upload] of uploads) {
      if (activeUploads === maxActiveUploads) break;
      if (upload.started) continue;

      upload.started = true;
      activeUploads += 1;
      const isCurrent = () => uploads.get(id) === upload;

      void Promise.resolve()
        .then(() => upload.run(prepare, isCurrent))
        .catch((error: unknown) => {
          if (isCurrent()) upload.onError(error);
        })
        .finally(() => {
          if (isCurrent()) uploads.delete(id);
          activeUploads -= 1;
          startWaitingUploads();
        });
    }
  };

  return {
    enqueue(id: string, upload: StudioPhotoUpload) {
      if (uploads.has(id)) return;
      uploads.set(id, { ...upload, started: false });
      startWaitingUploads();
    },
    remove(id: string) {
      uploads.delete(id);
    },
    clear() {
      uploads.clear();
    },
  };
};
