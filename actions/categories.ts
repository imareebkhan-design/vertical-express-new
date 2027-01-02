"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAdminUser } from "@/lib/services/admin/authz";
import { CATEGORY_GROUPS, saveCategory, setCategoryActive } from "@/lib/services/admin/categories";
import { categorySlug } from "@/lib/services/admin/taxonomy-slug";
import { productTypeLabel } from "@/lib/services/admin/product-create";
import { CATEGORY_TAX_SELECT, categoryTax } from "@/lib/services/tax";
import { HSN_PATTERN, MAX_GST_PCT, setCategoryTax } from "@/lib/services/admin/category-tax";
import { type ActionResult, fail, succeed } from "@/lib/validators";
import { db } from "@/lib/db";

/** Creating and editing categories from the console. Rules: lib/services/admin/categories.ts. */

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s));

const schema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "The slug may use lowercase letters, numbers and single hyphens only"),
  name: z.string().trim().min(2, "A category needs a name").max(80),
  group: z.enum(CATEGORY_GROUPS as [string, ...string[]]),
  description: optionalText(600),
  sortOrder: z.coerce.number().int().min(0).max(9999),
  isActive: z.boolean(),
  seoTitle: optionalText(70),
  seoDescription: optionalText(160),
  /** Present when editing: the slug being edited (which cannot change). */
  existingSlug: z.string().trim().optional(),
});

export async function adminSaveCategory(input: unknown): Promise<ActionResult<{ created: boolean }>> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Those details are not valid");
  const { existingSlug, ...data } = parsed.data;
  if (existingSlug && existingSlug !== data.slug) {
    return fail("VALIDATION", "A category's slug cannot change: links and the department directory depend on it");
  }

  const result = await saveCategory(
    { ...data, group: data.group as (typeof CATEGORY_GROUPS)[number] },
    { id: admin.id, email: admin.email },
    existingSlug
  );
  if (!result.ok) {
    if (result.code === "NOT_FOUND") return fail("NOT_FOUND", "That category no longer exists");
    if (result.code === "NAME_TAKEN") return fail("CONFLICT", "Another category already has that name");
    return fail("CONFLICT", "Another category already uses that slug");
  }

  revalidatePath("/admin/categories");
  revalidatePath("/categories");
  revalidatePath(`/category/${data.slug}`);
  revalidatePath("/", "layout");
  return succeed({ created: result.created });
}

/** Show or hide one category. Products keep their status; see `setCategoryActive`. */
export async function adminSetCategoryActive(slug: unknown, isActive: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsedSlug = schema.shape.slug.safeParse(slug);
  if (!parsedSlug.success) return fail("VALIDATION", "That is not a category slug");
  const parsedActive = z.boolean().safeParse(isActive);
  if (!parsedActive.success) return fail("VALIDATION", "Choose whether the category is shown");

  const result = await setCategoryActive(parsedSlug.data, parsedActive.data, { id: admin.id, email: admin.email });
  if (result === "missing") return fail("NOT_FOUND", "That category no longer exists");

  revalidatePath("/admin/categories");
  revalidatePath("/categories");
  revalidatePath(`/category/${parsedSlug.data}`);
  revalidatePath("/", "layout");
  return succeed({ changed: result === "changed" });
}

const taxSchema = z.object({
  slug: schema.shape.slug,
  hsn: z.string().trim().regex(HSN_PATTERN, "An HSN code is 4, 6 or 8 digits"),
  /* As typed: a blank box must not read as 0%. */
  ratePct: z
    .string()
    .trim()
    .regex(/^\d{1,2}(?:\.\d{1,2})?$/, "Enter the GST rate as a number, for example 18")
    .transform(Number)
    .refine((n) => n <= MAX_GST_PCT, `A GST rate above ${MAX_GST_PCT}% is not accepted`),
  confirmedBy: z.string().trim().min(3, "Say who confirmed this, for example your accountant's name").max(200),
  /** How many withdrawn approvals the operator has been shown and accepted. */
  acceptWithdrawals: z.number().int().min(0).default(0),
});

/** Set or confirm a category's HSN and GST rate. Rules: lib/services/admin/category-tax.ts. */
export async function adminSetCategoryTax(input: unknown): Promise<ActionResult<{ changed: boolean; reviewsWithdrawn: number }>> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsed = taxSchema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Those details are not valid");
  const { slug, acceptWithdrawals, ...tax } = parsed.data;

  const result = await setCategoryTax(slug, tax, { id: admin.id, email: admin.email }, acceptWithdrawals);
  if (!result.ok) {
    if (result.code === "WITHDRAWS_REVIEWS") {
      return fail("CONFLICT", "This change withdraws price approvals", undefined, { reviews: result.reviews });
    }
    if (result.code === "NOT_FOUND") return fail("NOT_FOUND", "That category no longer exists");
    return fail("VALIDATION", "Those details are not valid");
  }

  revalidatePath("/admin/categories");
  revalidatePath("/admin/listing");
  revalidatePath("/", "layout");
  return succeed({ changed: result.changed, reviewsWithdrawn: result.reviewsWithdrawn });
}

/**
 * "+ New category" on the product form (issue #7).
 *
 * Creates the category HIDDEN (isActive false) and hands back what the form
 * needs to select it, so a draft can be filed under it straight away while the
 * category itself stays off the storefront until the owner shows it on the
 * Categories page. It has no tax mapping until an HSN/GST rate is confirmed and
 * set on that page; the form says "Not configured", and the publish check refuses
 * to sell anything in it until then (lib/services/admin/publish-guard.ts).
 * Nothing about a draft depends on either.
 *
 * The department group is chosen, never guessed: it decides where the category
 * is listed once shown.
 */
const quickSchema = z.object({
  name: schema.shape.name,
  group: schema.shape.group,
});

export async function adminQuickAddCategory(input: unknown): Promise<
  ActionResult<{
    id: string;
    name: string;
    slug: string;
    group: string;
    isBulk: boolean;
    isActive: boolean;
    hsn: string | null;
    gstRatePct: number | null;
    typeLabel: string;
    existed: boolean;
  }>
> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsed = quickSchema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Those details are not valid");
  const name = parsed.data.name;
  const slug = categorySlug(name);
  if (!schema.shape.slug.safeParse(slug).success) return fail("VALIDATION", "A category name needs at least two letters or numbers");

  const result = await saveCategory(
    {
      slug,
      name,
      group: parsed.data.group as (typeof CATEGORY_GROUPS)[number],
      description: null,
      sortOrder: 0,
      isActive: false,
      seoTitle: null,
      seoDescription: null,
    },
    { id: admin.id, email: admin.email }
  );
  const option = (
    { hsnCode, gstRateBps, ...c }: { id: string; name: string; slug: string; group: string; isBulk: boolean; isActive: boolean; hsnCode: string | null; gstRateBps: number | null },
    existed: boolean
  ) => ({
    ...c,
    hsn: categoryTax({ hsnCode, gstRateBps })?.hsn ?? null,
    gstRatePct: categoryTax({ hsnCode, gstRateBps })?.ratePct ?? null,
    typeLabel: productTypeLabel(c.slug),
    existed,
  });
  if (!result.ok) {
    /* Already there (perhaps added by someone else since the form loaded):
       hand it back so the form selects it and the draft is kept. Hidden or
       shown, it keeps its own settings; nothing about it is changed here. */
    const existing = await db.category.findFirst({
      where: { OR: [{ slug }, { name: { equals: name, mode: "insensitive" } }] },
      select: { id: true, name: true, slug: true, group: true, isBulk: true, isActive: true, ...CATEGORY_TAX_SELECT },
    });
    if (existing) return succeed(option(existing, true));
    return fail("CONFLICT", `The web address "${slug}" is already used by another category. Use a different name.`);
  }

  revalidatePath("/admin/categories");
  revalidatePath("/admin/listing");
  return succeed(option({ id: result.id, name, slug, group: parsed.data.group, isBulk: false, isActive: false, hsnCode: null, gstRateBps: null }, false));
}
