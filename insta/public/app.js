const captureButton = document.querySelector("#capture");
const captureLabel = document.querySelector("#capture-label");
const card = document.querySelector("#card");
const photoButton = document.querySelector("#photo");
const photoImage = document.querySelector("#photo-image");
const qrCode = document.querySelector("#qr-code");
const qrStatus = document.querySelector("#qr-status");
const qrHint = document.querySelector("#qr-hint");
const message = document.querySelector("#message");
const camera = document.querySelector("#camera");

const CAMERA_START_TIMEOUT_MS = 3000;
const CAMERA_WARMUP_MS = 350;
const MAX_IMAGE_EDGE = 1600;
const JPEG_QUALITY = 0.9;

let photoBlob = null;
let photoObjectUrl = null;
let captureBusy = false;
let uploadBusy = false;
let uploaded = false;

captureButton.addEventListener("click", () => {
  void takePhoto();
});

photoButton.addEventListener("click", () => {
  void sharePhoto();
});

window.addEventListener("pagehide", () => {
  stopCameraStream();
  if (photoObjectUrl) {
    URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = null;
  }
});

async function takePhoto() {
  if (captureBusy) {
    return;
  }

  captureBusy = true;
  message.textContent = "";
  setCaptureState(true, "Opening camera…");

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "The camera needs HTTPS (or localhost) and a browser with getUserMedia.",
      );
    }

    const blob = await captureCameraFrame();
    const nextPhotoUrl = URL.createObjectURL(blob);
    try {
      photoImage.src = nextPhotoUrl;
      await photoImage.decode();
    } catch (error) {
      URL.revokeObjectURL(nextPhotoUrl);
      photoImage.removeAttribute("src");
      throw error;
    }

    photoBlob = blob;
    photoObjectUrl = nextPhotoUrl;
    card.hidden = false;
    captureButton.hidden = true;
    photoButton.focus({ preventScroll: true });
  } catch (error) {
    message.textContent = cameraErrorMessage(error);
    setCaptureState(false, "Take photo");
  } finally {
    captureBusy = false;
  }
}

async function captureCameraFrame() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });

    camera.srcObject = stream;
    await camera.play();
    await waitForVideoSize(camera);

    // Give auto-exposure a moment after the first frame.
    await delay(CAMERA_WARMUP_MS);
    return await videoFrameToJpeg(camera);
  } finally {
    stopCameraStream();
  }
}

async function waitForVideoSize(video) {
  const deadline = performance.now() + CAMERA_START_TIMEOUT_MS;

  while (video.videoWidth === 0 || video.videoHeight === 0) {
    if (performance.now() >= deadline) {
      throw new Error("The camera did not start.");
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

function videoFrameToJpeg(video) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (sourceWidth === 0 || sourceHeight === 0) {
    throw new Error("The camera returned no frame.");
  }

  const scale = Math.min(
    1,
    MAX_IMAGE_EDGE / Math.max(sourceWidth, sourceHeight),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sourceWidth * scale);
  canvas.height = Math.round(sourceHeight * scale);

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare the photo.");
  }

  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Could not encode the photo."));
        }
      },
      "image/jpeg",
      JPEG_QUALITY,
    );
  });
}

async function sharePhoto() {
  if (!photoBlob || uploadBusy || uploaded) {
    return;
  }

  uploadBusy = true;
  photoButton.disabled = true;
  qrCode.hidden = true;
  qrHint.hidden = true;
  qrStatus.hidden = false;
  qrStatus.textContent = "Uploading…";
  message.textContent = "";
  card.classList.add("is-flipped");

  try {
    const response = await fetch("/api/photos", {
      method: "POST",
      headers: {
        "Content-Type": "image/jpeg",
      },
      body: photoBlob,
    });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(payload.error || `Upload failed (${response.status}).`);
    }
    if (
      typeof payload.qrCodeDataUrl !== "string" ||
      !payload.qrCodeDataUrl.startsWith("data:image/svg+xml")
    ) {
      throw new Error("The server returned an invalid QR code.");
    }

    await loadImage(qrCode, payload.qrCodeDataUrl);
    uploaded = true;
    qrStatus.hidden = true;
    qrCode.hidden = false;
    qrHint.hidden = false;
  } catch (error) {
    card.classList.remove("is-flipped");
    qrStatus.hidden = true;
    qrStatus.textContent = "";
    photoButton.disabled = false;
    photoButton.focus({ preventScroll: true });
    message.textContent =
      error instanceof TypeError
        ? "Could not reach the server. Try again."
        : error.message || "Upload failed. Try again.";
  } finally {
    uploadBusy = false;
  }
}

function loadImage(image, source) {
  return new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true });
    image.addEventListener(
      "error",
      () => reject(new Error("Could not display the QR code.")),
      { once: true },
    );
    image.src = source;
  });
}

function setCaptureState(busy, label) {
  captureButton.disabled = busy;
  captureLabel.textContent = label;
}

function cameraErrorMessage(error) {
  switch (error.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access was blocked. Allow it in your browser and try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No usable camera was found.";
    case "NotReadableError":
      return "The camera is busy in another app. Close it and try again.";
    default:
      return error.message || "Could not take the photo. Try again.";
  }
}

function stopCameraStream() {
  const stream = camera.srcObject;
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
  camera.srcObject = null;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
