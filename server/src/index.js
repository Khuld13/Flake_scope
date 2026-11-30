import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import mongoose from 'mongoose';
import { dashboardRouter } from './routes/dashboard.js';
import { failuresRouter } from './routes/failures.js';
import { ciRouter } from './routes/ci.js';
import { authRouter } from './routes/auth.js';
import { runsRouter } from './routes/runs.js';
import { testsRouter } from './routes/tests.js';

const app = express();
const port = Number(process.env.PORT || 4000);
const configuredOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    const localDevelopmentOrigin = process.env.NODE_ENV !== 'production'
      && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin || '');
    if (!origin || configuredOrigins.includes(origin) || localDevelopmentOrigin) return callback(null, true);
    return callback(new Error('This browser origin is not allowed to access the FlakeScope API.'));
  },
  credentials: true
}));
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (_request, response) => {
  response.json({
    status: 'ok',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'demo',
    service: 'FlakeScope API'
  });
});

app.use('/api/auth', authRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/failures', failuresRouter);
app.use('/api/ci', ciRouter);
app.use('/api/runs', runsRouter);
app.use('/api/tests', testsRouter);

app.use((error, _request, response, _next) => {
  console.error(error);
  const status = error.status >= 400 && error.status < 600 ? error.status : 500;
  response.status(status).json({ message: status === 500 ? 'The server could not complete this request.' : error.message });
});

async function start() {
  if (process.env.MONGODB_URI) {
    try {
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 4000 });
      console.info('Connected to MongoDB.');
    } catch (error) {
      console.warn(`MongoDB is unavailable; serving demo data. ${error.message}`);
    }
  }

  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  app.listen(port, host, () => console.info(`FlakeScope API listening on http://${host}:${port}`));
}

start();
