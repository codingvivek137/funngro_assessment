
const DAILY_LIMIT_PAISE = 200000; // ₹2,000

function getISTDayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts
      .filter(part => part.type !== "literal")
      .map(part => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

async function withdraw(req, res, next) {
  const userId = req.user.id;
  const amountPaise = req.body.amountPaise;
  const idempotencyKey = req.get("Idempotency-Key");

  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return res.status(400).json({
      error: "amountPaise must be a positive integer"
    });
  }

  if (amountPaise > DAILY_LIMIT_PAISE) {
    return res.status(400).json({
      error: "Withdrawal cannot exceed the daily limit of ₹2,000"
    });
  }

  if (!idempotencyKey || idempotencyKey.length > 100) {
    return res.status(400).json({
      error: "A valid Idempotency-Key header is required"
    });
  }

  const existing = await Withdrawal.findOne({ userId, idempotencyKey });

  if (existing) {
    return res.status(200).json({
      withdrawalId: existing._id,
      status: existing.status
    });
  }

  const session = await mongoose.startSession();
  let withdrawal;

  const dayKey = getISTDayKey();

  try {
    await session.withTransaction(async () => {
      const user = await User.findById(userId).session(session);

      if (!user || !user.bankAccount?.verified) {
        const error = new Error("Verified bank account required");
        error.statusCode = 400;
        throw error;
      }

      const wallet = await Wallet.findOneAndUpdate(
        {
          userId,
          $expr: {
            $and: [
              {
                $gte: ["$balancePaise", amountPaise]
              },
              {
                $lte: [
                  {
                    $add: [
                      {
                        $cond: [
                          { $eq: ["$dailyWithdrawalDayKey", dayKey] },
                          { $ifNull: ["$dailyWithdrawalTotalPaise", 0] },
                          0
                        ]
                      },
                      amountPaise
                    ]
                  },
                  DAILY_LIMIT_PAISE
                ]
              }
            ]
          }
        },
        [
          {
            $set: {
              balancePaise: {
                $subtract: ["$balancePaise", amountPaise]
              },
              dailyWithdrawalDayKey: dayKey,
              dailyWithdrawalTotalPaise: {
                $add: [
                  {
                    $cond: [
                      { $eq: ["$dailyWithdrawalDayKey", dayKey] },
                      { $ifNull: ["$dailyWithdrawalTotalPaise", 0] },
                      0
                    ]
                  },
                  amountPaise
                ]
              }
            }
          }
        ],
        {
          new: true,
          session
        }
      );

      if (!wallet) {
        const error = new Error(
          "Insufficient balance or daily withdrawal limit exceeded"
        );
        error.statusCode = 400;
        throw error;
      }

      const [createdWithdrawal] = await Withdrawal.create(
        [{
          userId,
          idempotencyKey,
          amountPaise,
          status: "pending",
          gatewayReference: null,
          createdAt: new Date()
        }],
        { session }
      );

      withdrawal = createdWithdrawal;

      await Ledger.create(
        [{
          userId,
          withdrawalId: withdrawal._id,
          type: "withdrawal_reserved",
          amountPaise: -amountPaise,
          balanceAfterPaise: wallet.balancePaise,
          createdAt: new Date()
        }],
        { session }
      );

      await Outbox.create(
        [{
          eventType: "PAYOUT_REQUESTED",
          aggregateId: withdrawal._id,
          status: "pending",
          createdAt: new Date()
        }],
        { session }
      );
    });

    return res.status(202).json({
      withdrawalId: withdrawal._id,
      status: "pending",
      message: "Withdrawal request received"
    });
  } catch (error) {
    if (error.code === 11000) {
      const previous = await Withdrawal.findOne({
        userId,
        idempotencyKey
      });

      if (previous) {
        return res.status(200).json({
          withdrawalId: previous._id,
          status: previous.status
        });
      }
    }

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message
      });
    }

    return next(error);
  } finally {
    await session.endSession();
  }
}
