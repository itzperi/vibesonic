# Writesonic Clone - AI Content Generation Platform

A full-featured SaaS platform for AI-assisted content generation and editing, built with modern web technologies.

## 🚀 Features

- **User Management**: Email/password and OAuth authentication with team/organization support
- **AI Content Generation**: Multi-model orchestration with pluggable providers (OpenAI, Azure, etc.)
- **Rich Text Editor**: WYSIWYG editor with inline AI actions and markdown support
- **Template System**: Prompt templates with variables and marketplace
- **Billing & Subscriptions**: Stripe integration with usage-based metering
- **Real-time Collaboration**: Shared documents with live cursors and comments
- **Analytics Dashboard**: Usage tracking and conversion analytics
- **Admin Portal**: User management, content moderation, and system monitoring

## 🏗️ Architecture

### Frontend
- **Framework**: Next.js 14 with TypeScript
- **Styling**: Tailwind CSS + shadcn/ui components
- **Editor**: TipTap (ProseMirror-based)
- **State Management**: Zustand
- **Real-time**: Socket.IO client

### Backend
- **Runtime**: Node.js with TypeScript
- **Framework**: Express.js with Helmet, CORS
- **Database**: PostgreSQL with Prisma ORM
- **Cache**: Redis for sessions and rate limiting
- **Queue**: Bull Queue for background jobs
- **Auth**: JWT with refresh tokens
- **Billing**: Stripe integration
- **Real-time**: Socket.IO server

### Infrastructure
- **Containerization**: Docker & Docker Compose
- **Deployment**: Kubernetes manifests
- **CI/CD**: GitHub Actions
- **Monitoring**: Prometheus + Grafana
- **Error Tracking**: Sentry
- **File Storage**: AWS S3 compatible

## 🛠️ Quick Start

### Prerequisites
- Node.js 18+ and npm/yarn
- PostgreSQL 14+
- Redis 6+
- Docker (optional)

### Environment Setup

1. **Clone and install dependencies:**
```bash
git clone <repository-url>
cd writesonic-clone
npm install
```

2. **Set up environment variables:**
```bash
# Copy environment templates
cp .env.example .env
cp frontend/.env.local.example frontend/.env.local
cp backend/.env.example backend/.env
```

3. **Configure your environment:**
```bash
# Required for basic functionality
DATABASE_URL="postgresql://user:password@localhost:5432/writesonic"
REDIS_URL="redis://localhost:6379"
JWT_SECRET="your-super-secret-jwt-key"
NEXTAUTH_SECRET="your-nextauth-secret"

# Optional: AI providers (use test mode if not provided)
OPENAI_API_KEY="sk-..."
AZURE_OPENAI_ENDPOINT="https://..."

# Optional: Stripe (test mode)
STRIPE_SECRET_KEY="sk_test_..."
STRIPE_PUBLISHABLE_KEY="pk_test_..."
STRIPE_WEBHOOK_SECRET="whsec_..."

# Optional: OAuth providers
GOOGLE_CLIENT_ID="..."
GOOGLE_CLIENT_SECRET="..."
GITHUB_CLIENT_ID="..."
GITHUB_CLIENT_SECRET="..."
```

4. **Start the databases:**
```bash
# Using Docker Compose (recommended)
docker-compose up -d postgres redis

# Or start your local instances
```

5. **Initialize the database:**
```bash
cd backend
npm run db:migrate
npm run db:seed
```

6. **Start the development servers:**
```bash
# Terminal 1: Backend API
cd backend
npm run dev

# Terminal 2: Frontend
cd frontend
npm run dev

# Terminal 3: Background workers (optional)
cd backend
npm run workers
```

7. **Open your browser:**
- Frontend: http://localhost:3000
- Backend API: http://localhost:8000
- API Documentation: http://localhost:8000/docs

## 🧪 Testing

```bash
# Run all tests
npm test

# Backend tests
cd backend && npm test

# Frontend tests
cd frontend && npm test

# E2E tests
npm run test:e2e

# Load testing
npm run test:load
```

## 🚢 Deployment

### Docker Deployment
```bash
# Build and run with Docker Compose
docker-compose up --build

# Or build individual services
docker build -t writesonic-frontend ./frontend
docker build -t writesonic-backend ./backend
```

### Kubernetes Deployment
```bash
# Apply Kubernetes manifests
kubectl apply -f k8s/

# Or use Helm chart
helm install writesonic ./helm/writesonic
```

## 📝 API Documentation

The API documentation is available at `/docs` when running the backend server. Key endpoints:

- `POST /auth/register` - User registration
- `POST /auth/login` - User login
- `POST /api/generate` - AI content generation
- `GET /api/templates` - List prompt templates
- `POST /api/documents` - Create document
- `GET /api/analytics` - Usage analytics

## 🔧 Configuration

### AI Model Providers
Configure multiple AI providers in your environment:

```bash
# OpenAI
OPENAI_API_KEY="sk-..."
OPENAI_MODEL="gpt-4"

# Azure OpenAI
AZURE_OPENAI_ENDPOINT="https://..."
AZURE_OPENAI_API_KEY="..."
AZURE_OPENAI_DEPLOYMENT="gpt-4"

# Custom providers
CUSTOM_MODEL_ENDPOINT="https://..."
```

### Billing Plans
Default plans are configured in `backend/src/config/billing.ts`. Modify as needed:

```typescript
export const BILLING_PLANS = {
  free: { credits: 10000, price: 0 },
  pro: { credits: 100000, price: 2000 }, // $20/month
  enterprise: { credits: 1000000, price: 10000 } // $100/month
}
```

## 🔐 Security

- All passwords are hashed with bcrypt
- JWT tokens with refresh rotation
- Rate limiting on all endpoints
- Input validation and sanitization
- CSRF protection
- SQL injection prevention
- XSS protection

## 📊 Monitoring

Access monitoring dashboards:
- Grafana: http://localhost:3001 (admin/admin)
- Prometheus: http://localhost:9090
- Redis Commander: http://localhost:8081

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## 📄 License

MIT License - see LICENSE file for details.

## 🆘 Support

- Documentation: Check the `/docs` folder
- Issues: GitHub Issues
- Discussions: GitHub Discussions

---

**Note**: This is a demonstration project. For production use, ensure proper security auditing, load testing, and compliance with relevant regulations.
