# Spot Me

An AI-powered personal lifting coach that tracks your weightlifting sessions.

## Overview

SpotMe is a workout mobile/website application designed to help users create personalized workout routines and improve their exercise techniques. The user will enter information like their height, weight, fitness goals, equipment access, and experience level to generate a workout plan.
Users can also ask SpotMe to modify their current plan or give workout advice.
The overall goal of Spot Me is to provide users with accessible and personalized workout guidance without requiring a personal trainer.

DISCLAIMER: Much of the development was generated with AI using: GLM 5.3 Flash, GPT 6.1 Sol, and Opus 5.5.

**Course:** AIT-670

**Team:** Paulo Manalo, Ben Kirch, Charles Obiri-Yeboah

**Semester:** [Fall 2026]

## Project Structure

```
ait-670-project/
├── index.html      
├── styles.css      
├── script.js       
├── server.js       # Node server: Jev classification + Claude Haiku 5.5 generation
├── package.json    # Anthropic SDK dependency
└── README.md
```

## Usage

1. Install Node.js 22 or later and run `npm ci` to install the Anthropic SDK.
2. Copy `.env.example` to `.env` and fill in `TYPESAFE_API_KEY` for Jev
   classification and `ANTHROPIC_API_KEY` for Claude generation. Both keys and
   `TYPESAFE_MODEL` can also be supplied as process environment variables; those
   take precedence over `.env`.
3. Run `node server.js` (or `npm start`) and open http://localhost:5173.

