import { createHmac, createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Workspace } from '../models/Workspace.js';

const scrypt = promisify(scryptCallback);
const configuredSecret = process.env.SESSION_SECRET;
const sessionSecret = configuredSecret ? (configuredSecret.length >= 32 ? configuredSecret : '') : (process.env.NODE_ENV === 'production' ? '' : randomBytes(32).toString('hex'));
const cookieName = 'flakescope_session';
const sessionSeconds = 60 * 60 * 24 * 7;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function passwordDigest(password, salt) {
  return (await scrypt(password, salt, 64)).toString('hex');
}

function signSession(user) {
  if (!sessionSecret) throw httpError(503, 'Set SESSION_SECRET before enabling account sessions.');
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: String(user._id), workspaceId: String(user.workspaceId), exp: Math.floor(Date.now() / 1000) + sessionSeconds })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${createHmac('sha256', sessionSecret).update(unsigned).digest('base64url')}`;
}

function verifySession(token) {
  if (!sessionSecret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const unsigned = `${parts[0]}.${parts[1]}`;
  const actual = Buffer.from(parts[2]);
  const expected = Buffer.from(createHmac('sha256', sessionSecret).update(unsigned).digest('base64url'));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
  } catch { return null; }
}

function cookieToken(request) {
  const cookieHeader = request.headers.cookie || '';
  const pair = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
  return pair ? decodeURIComponent(pair.slice(cookieName.length + 1)) : '';
}

function setSessionCookie(response, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionSeconds}${secure}`);
}

function clearSessionCookie(response) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function cleanEmail(email) {
  if (typeof email !== 'string') throw httpError(400, 'Enter a valid email address.');
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw httpError(400, 'Enter a valid email address.');
  return normalized;
}

function cleanText(value, label, max = 80) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw httpError(400, `${label} is required (maximum ${max} characters).`);
  return value.trim();
}

export async function registerAccount({ displayName, email, password, workspaceName }) {
  if (!sessionSecret) throw httpError(503, 'Set SESSION_SECRET before enabling account sessions.');
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw httpError(400, 'Use a password between 12 and 256 characters.');
  const normalizedEmail = cleanEmail(email);
  if (await User.exists({ email: normalizedEmail })) throw httpError(409, 'An account with that email already exists.');

  const userId = new mongoose.Types.ObjectId();
  const workspaceId = new mongoose.Types.ObjectId();
  const ingestToken = randomBytes(32).toString('hex');
  const passwordSalt = randomBytes(16).toString('hex');
  const passwordHash = await passwordDigest(password, passwordSalt);
  const workspace = await Workspace.create({ _id: workspaceId, name: cleanText(workspaceName, 'Workspace name'), ingestTokenHash: hashToken(ingestToken), createdBy: userId });
  let user;
  try {
    user = await User.create({ _id: userId, displayName: cleanText(displayName, 'Name'), email: normalizedEmail, passwordSalt, passwordHash, workspaceId, role: 'owner' });
  } catch (error) {
    await Workspace.deleteOne({ _id: workspaceId });
    throw error;
  }
  return { user: publicUser(user), workspace: { id: String(workspace._id), name: workspace.name }, ingestToken, sessionToken: signSession(user) };
}

export async function loginAccount({ email, password }) {
  const normalizedEmail = cleanEmail(email);
  const user = await User.findOne({ email: normalizedEmail }).select('+passwordSalt +passwordHash');
  if (!user || typeof password !== 'string') throw httpError(401, 'Email or password is incorrect.');
  const actual = Buffer.from(await passwordDigest(password, user.passwordSalt), 'hex');
  const expected = Buffer.from(user.passwordHash, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw httpError(401, 'Email or password is incorrect.');
  return { user: publicUser(user), workspaceId: String(user.workspaceId), sessionToken: signSession(user) };
}

function publicUser(user) {
  return { id: String(user._id), displayName: user.displayName, email: user.email, workspaceId: String(user.workspaceId), role: user.role };
}

export function setLoginCookie(response, token) { setSessionCookie(response, token); }
export function unsetLoginCookie(response) { clearSessionCookie(response); }

export async function requireWorkspaceAuth(request, response, next) {
  if (request.path.startsWith('/api/health')) return next();
  if (mongoose.connection.readyState !== 1) {
    request.auth = { workspaceId: null, demo: true };
    return next();
  }

  const session = verifySession(cookieToken(request));
  if (!session || !mongoose.isValidObjectId(session.sub) || !mongoose.isValidObjectId(session.workspaceId)) {
    return response.status(401).json({ message: 'Sign in to access this workspace.' });
  }
  try {
    const user = await User.findById(session.sub).select('displayName email workspaceId role').lean();
    if (!user || String(user.workspaceId) !== session.workspaceId) return response.status(401).json({ message: 'Your session is no longer valid. Sign in again.' });
    request.auth = { user: publicUser(user), workspaceId: user.workspaceId, demo: false };
    next();
  } catch (error) { next(error); }
}

export async function rotateWorkspaceIngestToken(workspaceId) {
  const token = randomBytes(32).toString('hex');
  const workspace = await Workspace.findByIdAndUpdate(workspaceId, { ingestTokenHash: hashToken(token) }, { new: true }).select('name');
  if (!workspace) throw httpError(404, 'Workspace not found.');
  return { token, workspace: { id: String(workspace._id), name: workspace.name } };
}

export async function workspaceForIngestToken(token) {
  if (!token) return null;
  if (mongoose.connection.readyState !== 1) return null;
  return Workspace.findOne({ ingestTokenHash: hashToken(token) }).select('_id name');
}

export function extractBearerToken(request) {
  return request.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] || '';
}

