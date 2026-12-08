import { config } from "../config.js";
import { AppError } from "../utils/errors.js";

function safeFileName(name: string) {
  const clean = name.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
  return clean || "upload";
}

export function isSupabaseConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseServiceRoleKey && config.supabaseStorageBucket);
}

export async function createSupabaseSignedUpload(input: { userId: string; workspaceId: string; projectId: string; fileName: string; contentType: string }) {
  if (!isSupabaseConfigured()) {
    throw new AppError(400, "Supabase Storage is not configured yet. Add SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_STORAGE_BUCKET in .env.");
  }
  const baseUrl = config.supabaseUrl!.replace(/\/$/, "");
  const bucket = config.supabaseStorageBucket!;
  const path = `teamflow/${input.workspaceId}/${input.projectId}/${input.userId}/${Date.now()}-${safeFileName(input.fileName)}`;
  const signUrl = `${baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(signUrl, {
    method: "POST",
    headers: {
      apikey: config.supabaseServiceRoleKey!,
      Authorization: `Bearer ${config.supabaseServiceRoleKey!}`,
      "Content-Type": "application/json",
      "x-upsert": "false"
    },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({})
  }).catch(() => {
    console.error("[storage] Could not reach Supabase to sign an upload.");
    throw new AppError(502, "Could not reach Supabase Storage. Try again or check the backend SUPABASE_URL.");
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("[storage] Upload signing failed", { status: response.status });
    if (response.status === 401 || response.status === 403) {
      throw new AppError(502, "Supabase rejected the storage credentials. Check the backend service-role key.");
    }
    if (response.status === 404) {
      throw new AppError(502, "Supabase Storage bucket or endpoint was not found. Check the project URL and bucket name.");
    }
    throw new AppError(502, "Supabase could not create the upload link. Check the backend logs.");
  }

  const signedPath = payload?.signedUrl ?? payload?.signedURL ?? payload?.url;
  let uploadUrl: URL | null = null;
  if (typeof signedPath === "string" && signedPath) {
    const pathWithPrefix = signedPath.startsWith("/object/") ? `/storage/v1${signedPath}` : signedPath;
    try {
      uploadUrl = new URL(pathWithPrefix, baseUrl);
    } catch {
      throw new AppError(502, "Supabase returned an invalid upload link.");
    }
  }
  const token = uploadUrl?.searchParams.get("token");
  if (!uploadUrl || !token) throw new AppError(502, "Supabase did not return a signed upload link with a token.");
  return {
    provider: "supabase",
    uploadUrl: uploadUrl.toString(),
    token,
    path,
    file: {
      name: input.fileName,
      url: "",
      key: path,
      type: input.contentType
    }
  };
}

export async function createSupabaseSignedDownload(path: string, expiresIn = 300) {
  if (!isSupabaseConfigured()) {
    throw new AppError(400, "Supabase Storage is not configured yet.");
  }
  const baseUrl = config.supabaseUrl!.replace(/\/$/, "");
  const bucket = config.supabaseStorageBucket!;
  const signUrl = `${baseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(signUrl, {
    method: "POST",
    headers: {
      apikey: config.supabaseServiceRoleKey!,
      Authorization: `Bearer ${config.supabaseServiceRoleKey!}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ expiresIn })
  });
  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new AppError(400, payload.message ?? payload.error ?? "Could not create file access link.");
  const signedUrl = payload.signedUrl ?? payload.signedURL ?? (payload.signedURL ? `${baseUrl}/storage/v1${payload.signedURL}` : "");
  if (!signedUrl) throw new AppError(400, "Supabase did not return a file access link.");
  return signedUrl.startsWith("http") ? signedUrl : `${baseUrl}/storage/v1${signedUrl}`;
}
