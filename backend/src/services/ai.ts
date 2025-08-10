import OpenAI from 'openai';
import axios from 'axios';
import { getAIConfig } from '@/config/env';
import { logAI, logError } from '@/utils/logger';

export interface AIProvider {
  name: string;
  models: string[];
  generateText(params: GenerationParams): Promise<GenerationResult>;
}

export interface GenerationParams {
  prompt: string;
  model: string;
  provider: string;
  parameters?: {
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    stopSequences?: string[];
  };
}

export interface GenerationResult {
  content: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cost: number;
  };
  metadata?: any;
}

// OpenAI Provider
class OpenAIProvider implements AIProvider {
  name = 'openai';
  models = ['gpt-4', 'gpt-4-turbo', 'gpt-3.5-turbo', 'gpt-3.5-turbo-16k'];
  private client: OpenAI | null = null;

  constructor() {
    const config = getAIConfig();
    if (config.openai.apiKey) {
      this.client = new OpenAI({
        apiKey: config.openai.apiKey,
      });
    }
  }

  async generateText(params: GenerationParams): Promise<GenerationResult> {
    if (!this.client) {
      throw new Error('OpenAI API key not configured');
    }

    try {
      const response = await this.client.chat.completions.create({
        model: params.model,
        messages: [
          {
            role: 'user',
            content: params.prompt,
          },
        ],
        temperature: params.parameters?.temperature,
        max_tokens: params.parameters?.maxTokens,
        top_p: params.parameters?.topP,
        frequency_penalty: params.parameters?.frequencyPenalty,
        presence_penalty: params.parameters?.presencePenalty,
        stop: params.parameters?.stopSequences,
      });

      const content = response.choices[0]?.message?.content || '';
      const usage = response.usage;

      // Calculate approximate cost (these are example rates)
      const costPer1kTokens = this.getCostPer1kTokens(params.model);
      const cost = usage ? (usage.total_tokens / 1000) * costPer1kTokens : 0;

      return {
        content,
        usage: usage ? {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          totalTokens: usage.total_tokens,
          cost,
        } : undefined,
        metadata: {
          model: params.model,
          finish_reason: response.choices[0]?.finish_reason,
        },
      };
    } catch (error) {
      logError('OpenAI generation failed', error);
      throw new Error(`OpenAI generation failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private getCostPer1kTokens(model: string): number {
    // Example pricing (update with actual rates)
    const pricing: Record<string, number> = {
      'gpt-4': 0.03,
      'gpt-4-turbo': 0.01,
      'gpt-3.5-turbo': 0.002,
      'gpt-3.5-turbo-16k': 0.004,
    };
    return pricing[model] || 0.002;
  }
}

// Azure OpenAI Provider
class AzureOpenAIProvider implements AIProvider {
  name = 'azure';
  models = ['gpt-4', 'gpt-35-turbo'];
  private baseURL: string | null = null;
  private apiKey: string | null = null;

  constructor() {
    const config = getAIConfig();
    this.baseURL = config.azure.endpoint;
    this.apiKey = config.azure.apiKey;
  }

  async generateText(params: GenerationParams): Promise<GenerationResult> {
    if (!this.baseURL || !this.apiKey) {
      throw new Error('Azure OpenAI configuration not found');
    }

    try {
      const deployment = getAIConfig().azure.deployment || params.model;
      const url = `${this.baseURL}/openai/deployments/${deployment}/chat/completions?api-version=2023-12-01-preview`;

      const response = await axios.post(
        url,
        {
          messages: [
            {
              role: 'user',
              content: params.prompt,
            },
          ],
          temperature: params.parameters?.temperature,
          max_tokens: params.parameters?.maxTokens,
          top_p: params.parameters?.topP,
          frequency_penalty: params.parameters?.frequencyPenalty,
          presence_penalty: params.parameters?.presencePenalty,
          stop: params.parameters?.stopSequences,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'api-key': this.apiKey,
          },
        }
      );

      const content = response.data.choices[0]?.message?.content || '';
      const usage = response.data.usage;

      return {
        content,
        usage: usage ? {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          totalTokens: usage.total_tokens,
          cost: 0, // Azure pricing varies by region and deployment
        } : undefined,
        metadata: {
          model: params.model,
          finish_reason: response.data.choices[0]?.finish_reason,
        },
      };
    } catch (error) {
      logError('Azure OpenAI generation failed', error);
      throw new Error(`Azure OpenAI generation failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
}

// Mock Provider (for testing)
class MockProvider implements AIProvider {
  name = 'mock';
  models = ['mock-gpt'];

  async generateText(params: GenerationParams): Promise<GenerationResult> {
    // Simulate API delay
    await new Promise(resolve => setTimeout(resolve, 1000));

    const content = `This is a mock response for the prompt: "${params.prompt.substring(0, 50)}..."`;
    
    return {
      content,
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        cost: 0.001,
      },
      metadata: {
        model: params.model,
        finish_reason: 'stop',
      },
    };
  }
}

// Main AI Service
export class AIService {
  private providers: Map<string, AIProvider> = new Map();

  constructor() {
    // Register providers
    this.providers.set('openai', new OpenAIProvider());
    this.providers.set('azure', new AzureOpenAIProvider());
    this.providers.set('mock', new MockProvider());
  }

  async generateText(params: GenerationParams): Promise<GenerationResult> {
    const provider = this.providers.get(params.provider);
    
    if (!provider) {
      throw new Error(`Unknown AI provider: ${params.provider}`);
    }

    // Validate model for provider
    if (!provider.models.includes(params.model)) {
      throw new Error(`Model ${params.model} is not supported by provider ${params.provider}`);
    }

    logAI(params.provider, params.model);

    return await provider.generateText(params);
  }

  getAvailableProviders(): Array<{ name: string; models: string[] }> {
    return Array.from(this.providers.values()).map(provider => ({
      name: provider.name,
      models: provider.models,
    }));
  }

  isProviderAvailable(providerName: string): boolean {
    const provider = this.providers.get(providerName);
    
    if (!provider) {
      return false;
    }

    // Check if provider is properly configured
    try {
      if (providerName === 'openai') {
        return !!getAIConfig().openai.apiKey;
      }
      
      if (providerName === 'azure') {
        const config = getAIConfig().azure;
        return !!(config.endpoint && config.apiKey);
      }
      
      if (providerName === 'mock') {
        return true;
      }
      
      return false;
    } catch (error) {
      return false;
    }
  }

  getDefaultProvider(): string {
    // Return the first available provider
    for (const [name] of this.providers) {
      if (this.isProviderAvailable(name)) {
        return name;
      }
    }
    
    // Fallback to mock if no real providers are available
    return 'mock';
  }

  getDefaultModel(provider?: string): string {
    const providerName = provider || this.getDefaultProvider();
    const providerInstance = this.providers.get(providerName);
    
    if (!providerInstance) {
      return 'mock-gpt';
    }

    // Return the first model for the provider
    return providerInstance.models[0] || 'mock-gpt';
  }

  validateGenerationParams(params: GenerationParams): string[] {
    const errors: string[] = [];

    if (!params.prompt || params.prompt.trim().length === 0) {
      errors.push('Prompt is required');
    }

    if (params.prompt && params.prompt.length > 50000) {
      errors.push('Prompt is too long (max 50,000 characters)');
    }

    if (!this.providers.has(params.provider)) {
      errors.push(`Unknown provider: ${params.provider}`);
    }

    const provider = this.providers.get(params.provider);
    if (provider && !provider.models.includes(params.model)) {
      errors.push(`Model ${params.model} is not supported by provider ${params.provider}`);
    }

    if (params.parameters) {
      const { temperature, maxTokens, topP, frequencyPenalty, presencePenalty } = params.parameters;

      if (temperature !== undefined && (temperature < 0 || temperature > 2)) {
        errors.push('Temperature must be between 0 and 2');
      }

      if (maxTokens !== undefined && (maxTokens < 1 || maxTokens > 4000)) {
        errors.push('Max tokens must be between 1 and 4000');
      }

      if (topP !== undefined && (topP < 0 || topP > 1)) {
        errors.push('Top P must be between 0 and 1');
      }

      if (frequencyPenalty !== undefined && (frequencyPenalty < -2 || frequencyPenalty > 2)) {
        errors.push('Frequency penalty must be between -2 and 2');
      }

      if (presencePenalty !== undefined && (presencePenalty < -2 || presencePenalty > 2)) {
        errors.push('Presence penalty must be between -2 and 2');
      }
    }

    return errors;
  }
}

export default AIService;
