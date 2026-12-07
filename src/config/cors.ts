import cors from "cors";

const defaultAllowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
];

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

function getEnvAllowedOrigins(): string[] {
  const raw = [process.env.FRONTEND_URL, process.env.ALLOWED_ORIGINS]
    .filter((value): value is string => Boolean(value && value.trim()))
    .flatMap((value) => value.split(","))
    .map(normalizeOrigin)
    .filter(Boolean);

  return Array.from(new Set(raw));
}

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    const allowedOrigins = [...defaultAllowedOrigins, ...getEnvAllowedOrigins()];
    const normalizedOrigin = origin ? normalizeOrigin(origin) : undefined;

    if (
      !normalizedOrigin ||
      allowedOrigins.includes(normalizedOrigin) ||
      normalizedOrigin.startsWith("http://localhost:") ||
      normalizedOrigin.startsWith("http://127.0.0.1:")
    ) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "Idempotency-Key", "X-Idempotency-Key"],
  exposedHeaders: ["set-cookie"],
  optionsSuccessStatus: 200,
};

export const corsconf = cors(corsOptions);
