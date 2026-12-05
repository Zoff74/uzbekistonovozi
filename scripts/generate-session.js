//ЗАПУСК: node scripts/generate-session.js
require("dotenv").config({ path: ".env.local" });
const { TelegramClient } = require("teleproto");
const { StringSession } = require("teleproto/sessions");
const readline = require("node:readline/promises");

const apiId = Number(process.env.TELEGRAM_API_ID || 0);
const apiHash = process.env.TELEGRAM_API_HASH || "";

if (!apiId || !apiHash) {
    console.error("❌ Ошибка: TELEGRAM_API_ID или TELEGRAM_API_HASH не найдены в .env.local!");
    process.exit(1);
}

(async () => {
    console.log("🔄 Запуск авторизации в Telegram через MTProto...");
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    try {
        const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
            connectionRetries: 5,
        });

        await client.start({
            phoneNumber: async () => (await rl.question("📱 Введи свой номер телефона (в формате +998...): ")).trim(),
            password: async () => (await rl.question("🔑 Введи пароль двухэтапной аутентификации (если есть): ")).trim(),
            phoneCode: async () => (await rl.question("📬 Введи код подтверждения из Telegram: ")).trim(),
            onError: (err) => console.log("Ошибка:", err),
        });

        console.log("\n✅ Авторизация успешна!");
        const sessionString = client.session.save();
        console.log("\n👇 Скопируй эту строку и добавь в .env.local как TELEGRAM_STRING_SESSION:\n");
        console.log(sessionString);
        console.log("\n");
    } finally {
        rl.close();
        await client.disconnect().catch(() => {});
    }

    process.exit(0);
})();