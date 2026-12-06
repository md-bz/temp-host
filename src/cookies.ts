// Cookies are hardened in production and relaxed on plain-http dev.
export const isProd = process.env.NODE_ENV === "production";

export const sessionCookieOptions = {
    secure: isProd,
    sameSite: isProd ? ("None" as const) : ("Lax" as const),
    httpOnly: true,
    path: "/",
};

// the csrf token never needs to be sent cross-site
export const csrfCookieOptions = {
    secure: isProd,
    sameSite: "Lax" as const,
    httpOnly: true,
    path: "/",
};
