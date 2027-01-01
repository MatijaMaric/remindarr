import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok, err } from "./response";
import { zValidator } from "../lib/validator";
import { getDashboardStats } from "../db/repository/stats";
import { getYearInReview } from "../db/repository/year-in-review";

const yearParam = z.object({
  year: z.coerce.number().int().min(1970).max(2100),
});

const app = new Hono<AppEnv>();

app.get("/", async (c) => {
  const user = c.get("user")!;
  return ok(c, await getDashboardStats(user.id));
});

app.get("/year/:year", zValidator("param", yearParam), async (c) => {
  const { year } = c.req.valid("param");
  const currentYear = new Date().getUTCFullYear();
  if (year > currentYear) {
    return err(c, "Year cannot be in the future", 400);
  }
  const user = c.get("user")!;
  const review = await getYearInReview(user.id, year);
  return ok(c, { ...review });
});

export default app;
