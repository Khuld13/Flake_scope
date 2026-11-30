import { Router } from 'express';
import mongoose from 'mongoose';
import { Workspace } from '../models/Workspace.js';
import {
  loginAccount, registerAccount, requireWorkspaceAuth,
  rotateWorkspaceIngestToken, setLoginCookie, unsetLoginCookie
} from '../services/auth.js';

export const authRouter = Router();
const attempts = new Map();
const windowMs = 15 * 60 * 1000;
const maxAttempts = 10;

function limitAuthAttempts(request, response, next) {
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  const key = request.socket.remoteAddress || 'unknown';
  const entry = attempts.get(key) || { count: 0, until: now + windowMs };
  if (entry.until <= now) { entry.count = 0; entry.until = now + windowMs; }
  entry.count += 1;
  attempts.set(key, entry);
  if (entry.count > maxAttempts) return response.status(429).json({ message: 'Too many account attempts. Try again in a few minutes.' });
  next();
}

function requireDatabase(_request, response, next) {
  if (mongoose.connection.readyState !== 1) return response.status(503).json({ message: 'Connect MongoDB before creating accounts or saving workspace data.' });
  next();
}

authRouter.get('/me', requireWorkspaceAuth, async (request, response, next) => {
  if (request.auth.demo) return response.json({ mode: 'demo', user: null, workspace: null });
  try {
    const workspace = await Workspace.findById(request.auth.workspaceId).select('name').lean();
    response.json({ mode: 'live', user: request.auth.user, workspace: workspace ? { id: String(workspace._id), name: workspace.name } : null });
  } catch (error) { next(error); }
});

authRouter.post('/register', requireDatabase, limitAuthAttempts, async (request, response, next) => {
  try {
    const result = await registerAccount(request.body || {});
    setLoginCookie(response, result.sessionToken);
    response.status(201).json({ user: result.user, workspace: result.workspace, ingestToken: result.ingestToken });
  } catch (error) {
    if (error.status) return response.status(error.status).json({ message: error.message });
    if (error.code === 11000) return response.status(409).json({ message: 'An account with that email already exists.' });
    next(error);
  }
});

authRouter.post('/login', requireDatabase, limitAuthAttempts, async (request, response, next) => {
  try {
    const result = await loginAccount(request.body || {});
    setLoginCookie(response, result.sessionToken);
    const workspace = await Workspace.findById(result.workspaceId).select('name').lean();
    response.json({ user: result.user, workspace: workspace ? { id: String(workspace._id), name: workspace.name } : null });
  } catch (error) {
    if (error.status) return response.status(error.status).json({ message: error.message });
    next(error);
  }
});

authRouter.post('/logout', (_request, response) => {
  unsetLoginCookie(response);
  response.json({ message: 'Signed out.' });
});

authRouter.post('/ingest-token', requireDatabase, requireWorkspaceAuth, async (request, response, next) => {
  try {
    const result = await rotateWorkspaceIngestToken(request.auth.workspaceId);
    response.json(result);
  } catch (error) {
    if (error.status) return response.status(error.status).json({ message: error.message });
    next(error);
  }
});
