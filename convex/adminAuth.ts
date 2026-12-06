import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalQuery, query, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'

type DatabaseContext = QueryCtx | MutationCtx

function configuredAdminEmail() {
  return process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() ?? ''
}

async function userIsSuperAdmin(ctx: DatabaseContext, userId: Id<'users'>) {
  const expectedEmail = configuredAdminEmail()
  if (!expectedEmail) return false
  const user = await ctx.db.get(userId)
  return typeof user?.email === 'string' && user.email.trim().toLowerCase() === expectedEmail
}

export async function hasSuperAdminAccess(ctx: DatabaseContext) {
  const userId = await getAuthUserId(ctx)
  if (!userId) return false
  return await userIsSuperAdmin(ctx, userId)
}

export async function requireSuperAdmin(ctx: DatabaseContext) {
  const userId = await getAuthUserId(ctx)
  if (!userId || !(await userIsSuperAdmin(ctx, userId))) throw new Error('Super-admin access required.')
  return String(userId)
}

export const canAccessCalibration = query({ args: {}, handler: hasSuperAdminAccess })

export const verifySuperAdminInternal = internalQuery({
  args: { userId: v.id('users') },
  handler: (ctx, { userId }) => userIsSuperAdmin(ctx, userId),
})

export async function requireSuperAdminAction(ctx: ActionCtx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new Error('Sign in required.')
  const authorized = await ctx.runQuery((internal as any).adminAuth.verifySuperAdminInternal, { userId })
  if (!authorized) throw new Error('Super-admin access required.')
  return String(userId)
}
