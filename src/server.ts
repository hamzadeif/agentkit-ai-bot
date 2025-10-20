import express from "express";
import cors from "cors";
import * as dotenv from "dotenv";
import { Wallet } from "@coinbase/coinbase-sdk";
import { Coinbase } from "@coinbase/coinbase-sdk";
import { TwitterApi } from "twitter-api-v2";
import { ChatOpenAI } from "@langchain/openai";
import * as fs from "fs";
import path from "path";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Configure a file to persist the agent's CDP MPC Wallet Data
const WALLET_DATA_FILE = "wallet_data.txt";

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));

// Initialize wallet
let wallet: Wallet | undefined;

// Initialize Twitter client
const twitterClient = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY!,
  appSecret: process.env.TWITTER_API_SECRET!,
  accessToken: process.env.TWITTER_ACCESS_TOKEN!,
  accessSecret: process.env.TWITTER_ACCESS_SECRET!,
});

// Initialize OpenAI
const llm = new ChatOpenAI({
  openAIApiKey: process.env.OPENAI_API_KEY!,
  modelName: "gpt-4o-mini",
  temperature: 0.9, // More creative for tweet generation
});

async function initializeWallet() {
  console.log("🚀 Initializing CDP Wallet...");
  
  // Configure Coinbase SDK
  Coinbase.configure({
    apiKeyName: process.env.CDP_API_KEY_NAME!,
    privateKey: process.env.CDP_API_KEY_PRIVATE_KEY!,
  });

  let walletDataStr: string | null = null;

  // Read existing wallet data if available
  if (fs.existsSync(WALLET_DATA_FILE)) {
    try {
      walletDataStr = fs.readFileSync(WALLET_DATA_FILE, "utf8");
      console.log("📂 Loaded existing wallet data");
      const walletData = JSON.parse(walletDataStr);
      wallet = await Wallet.import(walletData);
    } catch (error) {
      console.error("Error reading wallet data:", error);
    }
  }

  // Create new wallet if none exists
  if (!wallet) {
    console.log("🆕 Creating new wallet...");
    wallet = await Wallet.create({ networkId: "base-sepolia" });
    
    // Save wallet data
    const exportedWallet = await wallet.export();
    fs.writeFileSync(WALLET_DATA_FILE, JSON.stringify(exportedWallet));
  }

  // Get wallet address
  const walletAddress = await wallet.getDefaultAddress();
  console.log("✅ CDP Wallet initialized!");
  console.log("💼 Wallet Address:", walletAddress.getId());
  
  return wallet;
}

// API Routes

// Get wallet info
app.get("/api/wallet", async (req, res) => {
  try {
    if (!wallet) {
      return res.status(500).json({ error: "Wallet not initialized" });
    }

    const address = await wallet.getDefaultAddress();
    const balance = await wallet.listBalances();
    
    res.json({
      address: address.getId(),
      network: wallet.getNetworkId(),
      balances: balance,
    });
  } catch (error) {
    console.error("Error getting wallet info:", error);
    res.status(500).json({ error: "Failed to get wallet info" });
  }
});

// Request faucet funds
app.post("/api/faucet", async (req, res) => {
  try {
    if (!wallet) {
      return res.status(500).json({ error: "Wallet not initialized" });
    }

    console.log("🚰 Requesting faucet funds...");
    const address = await wallet.getDefaultAddress();
    const faucetTx = await address.faucet();
    
    await faucetTx.wait();
    
    console.log("✅ Faucet funds received!");
    res.json({
      success: true,
      message: "Faucet funds received successfully!",
      transactionHash: faucetTx.getTransactionHash(),
    });
  } catch (error: any) {
    console.error("Error requesting faucet:", error);
    res.status(500).json({ 
      error: "Failed to request faucet funds",
      message: error.message 
    });
  }
});

// Send funds to an address
app.post("/api/transfer", async (req, res) => {
  try {
    if (!wallet) {
      return res.status(500).json({ error: "Wallet not initialized" });
    }

    const { toAddress, amount, assetId } = req.body;

    if (!toAddress || !amount) {
      return res.status(400).json({ 
        error: "Missing required fields: toAddress and amount" 
      });
    }

    console.log(`💸 Transferring ${amount} ${assetId || "ETH"} to ${toAddress}...`);

    const transfer = await wallet.createTransfer({
      amount: parseFloat(amount),
      assetId: assetId || "eth",
      destination: toAddress,
      gasless: false,
    });

    await transfer.wait();

    console.log("✅ Transfer completed!");
    res.json({
      success: true,
      message: "Transfer completed successfully!",
      transactionHash: transfer.getTransactionHash(),
      transactionLink: transfer.getTransactionLink(),
    });
  } catch (error: any) {
    console.error("Error transferring funds:", error);
    res.status(500).json({ 
      error: "Failed to transfer funds",
      message: error.message 
    });
  }
});

// Generate tweet using OpenAI
app.post("/api/generate-tweet", async (req, res) => {
  try {
    const { companyName, twitterHandle, amount, assetId, aiModel } = req.body;

    if (!companyName || !twitterHandle || !amount) {
      return res.status(400).json({ 
        error: "Missing required fields: companyName, twitterHandle, and amount" 
      });
    }

    console.log(`🤖 Generating tweet for ${companyName} (@${twitterHandle})...`);

    // Create a prompt for the AI
    const prompt = `You are a creative social media manager. Generate a fun, engaging tweet announcing that ${companyName} just made a payment.

Details:
- Company: ${companyName}
- Twitter Handle: @${twitterHandle}
- Amount: ${amount} ${assetId.toUpperCase()}
- Network: Base Sepolia

Requirements:
- Must be under 280 characters
- Include the @${twitterHandle} mention
- Make it funny, celebratory, and engaging
- Include relevant emojis
- Mention the amount prominently
- Tag it as a crypto/web3 payment
- Be creative but professional
- Add a call to action or celebration

Generate only the tweet text, nothing else.`;

    const response = await llm.invoke(prompt);
    const tweetText = response.content.toString().trim();

    console.log("✅ Tweet generated!");
    res.json({
      success: true,
      tweet: tweetText,
    });
  } catch (error: any) {
    console.error("Error generating tweet:", error);
    res.status(500).json({ 
      error: "Failed to generate tweet",
      message: error.message 
    });
  }
});

// Post tweet to Twitter
app.post("/api/post-tweet", async (req, res) => {
  try {
    const { tweetText } = req.body;

    if (!tweetText) {
      return res.status(400).json({ 
        error: "Missing required field: tweetText" 
      });
    }

    console.log(`🐦 Posting tweet to Twitter...`);

    const result = await twitterClient.v2.tweet(tweetText);

    console.log("✅ Tweet posted successfully!");
    res.json({
      success: true,
      message: "Tweet posted successfully!",
      tweetId: result.data.id,
      tweetUrl: `https://twitter.com/user/status/${result.data.id}`,
    });
  } catch (error: any) {
    console.error("Error posting tweet:", error);
    res.status(500).json({ 
      error: "Failed to post tweet",
      message: error.message 
    });
  }
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({ 
    status: "ok",
    walletInitialized: !!wallet 
  });
});

// Start server
async function startServer() {
  try {
    await initializeWallet();
    
    app.listen(PORT, () => {
      console.log(`\n🌐 Server running on http://localhost:${PORT}`);
      console.log(`📡 API available at http://localhost:${PORT}/api`);
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

startServer();

