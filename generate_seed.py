import random
from datetime import datetime, timedelta
from pathlib import Path


SCHEMA_NAME = "partybox_db"
ROW_COUNT = 105
OUTPUT_FILE = Path(__file__).resolve().parent / "seed_data.sql"

random.seed(20261201)


def sql_string(value):
    return "'" + str(value).replace("\\", "\\\\").replace("'", "''") + "'"


def sql_datetime(value):
    return sql_string(value.strftime("%Y-%m-%d %H:%M:%S"))


def base_timestamp(index):
    return datetime(2025, 1, 1, 18, 0, 0) + timedelta(
        days=index * 3,
        hours=(index * 5) % 17,
        minutes=(index * 11) % 60,
    )


def insert_rows(table, columns, rows):
    lines = [f"INSERT INTO `{table}` ({', '.join(f'`{column}`' for column in columns)}) VALUES"]
    lines.append(
        ",\n".join("  (" + ", ".join(row) + ")" for row in rows) + ";"
    )
    return "\n".join(lines)


def truncate_statement(table):
    return f"TRUNCATE TABLE `{table}`;"


lines = [
    f"USE `{SCHEMA_NAME}`;",
    "SET FOREIGN_KEY_CHECKS = 0;",
    "",
]

table_names = [
    "USER",
    "ROOM",
    "USER_IN_ROOM",
    "GAME",
    "GAME_MATCH",
    "BLUFF_PROMPT",
    "BLUFF_SUBMISSION",
    "BLUFF_VOTE",
    "DEFUSE_SCENARIO",
    "DEFUSE_ATTEMPT",
    "SPY_LOCATION",
    "SPY_ROUND",
    "ACHIEVEMENT",
    "USER_has_ACHIEVEMENT",
]
lines.extend(truncate_statement(table) for table in table_names)
lines.append("")

first_names = [
    "Alex", "Jamie", "Taylor", "Morgan", "Sam", "Riley", "Jordan", "Casey",
    "Avery", "Charlie", "Drew", "Quinn", "Reese", "Skyler", "Robin", "Emerson",
]
last_names = [
    "Stone", "Rivera", "Chen", "Patel", "Martin", "Kim", "Brown", "Garcia",
    "Wilson", "Nguyen", "Clark", "Walker", "Lopez", "Allen", "Young", "Baker",
]
status_choices = ["WAITING", "PLAYING", "FINISHED"]

users = []
for i in range(1, ROW_COUNT + 1):
    first = first_names[(i - 1) % len(first_names)]
    last = last_names[((i - 1) * 5) % len(last_names)]
    username = f"{first.lower()}.{last.lower()}{i}"
    password = f"pw{random.randint(100000, 999999)}"
    email = f"{username}@example.com"
    avatar = f"https://i.pravatar.cc/150?u=user{i:03d}"
    created = base_timestamp(i - 1) - timedelta(days=180)
    total_points = random.randint(0, 4500)
    users.append((
        str(i),
        sql_string(username),
        sql_string(password),
        sql_string(email),
        sql_string(avatar),
        sql_datetime(created),
        str(total_points),
    ))
lines.append(insert_rows(
    "USER",
    ["ID", "USERNAME", "PASSWORD", "EMAIL", "AVATAR_LINK", "CREATION_TIMESTAMP", "TOTAL_POINTS"],
    users,
))
lines.append("")

rooms = []
room_codes = set()
for i in range(1, ROW_COUNT + 1):
    while True:
        code = "".join(random.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(4))
        if code not in room_codes:
            room_codes.add(code)
            break
    host_id = ((i - 1) * 7 % ROW_COUNT) + 1
    status = status_choices[(i - 1) % len(status_choices)]
    created = base_timestamp(i - 1)
    rooms.append((str(i), sql_string(code), str(host_id), sql_string(status), sql_datetime(created)))
lines.append(insert_rows(
    "ROOM",
    ["ID", "ROOM_CODE", "HOST_USER_ID", "STATUS", "CREATION_TIMESTAMP"],
    rooms,
))
lines.append("")

memberships = []
for i in range(1, ROW_COUNT + 1):
    room_id = i
    user_id = ((i - 1) * 7 % ROW_COUNT) + 1
    nickname = f"{first_names[(i - 1) % len(first_names)]}"
    score = random.randint(0, 240)
    joined = base_timestamp(i - 1) + timedelta(minutes=5)
    memberships.append((str(room_id), str(user_id), sql_string(nickname), str(score), sql_datetime(joined)))
lines.append(insert_rows(
    "USER_IN_ROOM",
    ["ROOM_ID", "USER_ID", "NICKNAME", "SESSION_SCORE", "JOIN_TIMESTAMP"],
    memberships,
))
lines.append("")

game_catalog = [
    ("The Bluff Game", "Spot the fake answer", "Players read a prompt and submit believable lies."),
    ("Find the Spy", "Guess who is bluffing", "Find the spy while avoiding giving away the secret location."),
    ("Co-op Defuse", "Cut the right wire", "Work together under pressure to solve the defuse clues."),
]
games = []
for i in range(1, ROW_COUNT + 1):
    title_base, tagline_base, rules_base = game_catalog[(i - 1) % len(game_catalog)]
    title = f"{title_base} {i}" if i > 3 else title_base
    tagline = f"{tagline_base} - round {i}"
    rules = f"{rules_base} Edition {i}: follow the host instructions."
    min_players = random.randint(2, 4)
    max_players = random.randint(max(min_players, 6), 12)
    timer = random.choice([30, 45, 60, 90, 120])
    games.append((
        str(i),
        sql_string(title),
        sql_string(tagline),
        sql_string(rules),
        str(min_players),
        str(max_players),
        str(timer),
    ))
lines.append(insert_rows(
    "GAME",
    ["ID", "TITLE", "TAGLINE", "RULES", "MIN_PLAYERS", "MAX_PLAYERS", "TIMER_SEC"],
    games,
))
lines.append("")

matches = []
for i in range(1, ROW_COUNT + 1):
    room_id = i
    game_id = ((i - 1) % 3) + 1
    winner_id = "NULL" if i % 10 == 0 else str(((i - 1) * 11 % ROW_COUNT) + 1)
    started = base_timestamp(i - 1) + timedelta(minutes=10)
    ended = started + timedelta(minutes=random.randint(8, 35))
    matches.append((
        str(i),
        str(room_id),
        str(game_id),
        winner_id,
        sql_datetime(started),
        sql_datetime(ended),
    ))
lines.append(insert_rows(
    "GAME_MATCH",
    ["ID", "ROOM_ID", "GAME_ID", "WINNER_USER_ID", "START_TIMESTAMP", "END_TIMESTAMP"],
    matches,
))
lines.append("")

bluff_facts = [
    ("A group of flamingos is called what?", "A flamboyance", "Animals"),
    ("Which planet has the shortest day?", "Jupiter", "Space"),
    ("What is the only flying mammal?", "A bat", "Animals"),
    ("Which sea creature has three hearts?", "An octopus", "Nature"),
    ("What is the hottest planet?", "Venus", "Space"),
]
bluff_prompts = []
for i in range(1, ROW_COUNT + 1):
    question, answer, category = bluff_facts[(i - 1) % len(bluff_facts)]
    question = f"{question} (Set {i})"
    difficulty = random.choice(["Easy", "Medium", "Hard"])
    bluff_prompts.append((str(i), sql_string(question), sql_string(answer), sql_string(category), sql_string(difficulty)))
lines.append(insert_rows(
    "BLUFF_PROMPT",
    ["ID", "QUESTION", "CORRECT_ANSWER", "CATEGORY", "DIFFICULTY"],
    bluff_prompts,
))
lines.append("")

fake_answers = [
    "A parade of penguins",
    "A crown of stars",
    "The Great Martian Clock",
    "A pocket-sized galaxy",
    "The midnight umbrella",
]
bluff_submissions = []
for i in range(1, ROW_COUNT + 1):
    match_id = i
    prompt_id = ((i - 1) % ROW_COUNT) + 1
    user_id = ((i - 1) * 13 % ROW_COUNT) + 1
    submitted = base_timestamp(i - 1) + timedelta(minutes=12)
    bluff_submissions.append((
        str(i),
        str(match_id),
        str(prompt_id),
        str(user_id),
        sql_string(f"{fake_answers[(i - 1) % len(fake_answers)]} #{i}"),
        sql_datetime(submitted),
    ))
lines.append(insert_rows(
    "BLUFF_SUBMISSION",
    ["ID", "GAME_MATCH_ID", "BLUFF_PROMPT_ID", "USER_ID", "FAKE_ANSWER", "SUBMISSION_TIMESTAMP"],
    bluff_submissions,
))
lines.append("")

bluff_votes = []
for i in range(1, ROW_COUNT + 1):
    match_id = i
    voter_id = ((i - 1) * 17 % ROW_COUNT) + 1
    submission_id = i
    voted_truth = i % 5 == 0
    points = random.randint(0, 500)
    voted = base_timestamp(i - 1) + timedelta(minutes=16)
    bluff_votes.append((
        str(i),
        str(match_id),
        str(voter_id),
        str(submission_id),
        "1" if voted_truth else "0",
        str(points),
        sql_datetime(voted),
    ))
lines.append(insert_rows(
    "BLUFF_VOTE",
    ["ID", "GAME_MATCH_ID", "VOTER_USER_ID", "BLUFF_SUBMISSION_ID", "VOTED_TRUTH", "POINTS_EARNED", "VOTE_TIMESTAMP"],
    bluff_votes,
))
lines.append("")

defuse_scenarios = []
wire_colors = ["Red", "Blue", "Green", "Yellow"]
symbol_names = ["Radioactive", "Biohazard", "Skull", "Lightning", "Atom", "Flame"]
for i in range(1, ROW_COUNT + 1):
    symbol = symbol_names[(i - 1) % len(symbol_names)]
    correct_wire = wire_colors[(i - 1) % len(wire_colors)]
    clue1 = f"When {symbol.lower()} flashes, trust the {correct_wire.lower()} wire."
    clue2 = f"Ignore wires marked with the number {((i - 1) % 9) + 1}."
    clue3 = f"One safe wire remains: {correct_wire}."
    defuse_scenarios.append((
        str(i),
        sql_string(f"{symbol} {i}"),
        sql_string(correct_wire),
        sql_string(clue1),
        sql_string(clue2),
        sql_string(clue3),
    ))
lines.append(insert_rows(
    "DEFUSE_SCENARIO",
    ["ID", "SYMBOL_NAME", "CORRECT_WIRE", "CLUE_1", "CLUE_2", "CLUE_3"],
    defuse_scenarios,
))
lines.append("")

defuse_attempts = []
for i in range(1, ROW_COUNT + 1):
    match_id = i
    scenario_id = ((i - 1) % ROW_COUNT) + 1
    captain_id = ((i - 1) * 19 % ROW_COUNT) + 1
    chosen_wire = random.choice(wire_colors)
    successful = chosen_wire == wire_colors[(i - 1) % len(wire_colors)]
    time_left = random.randint(0, 59)
    attempted = base_timestamp(i - 1) + timedelta(minutes=20)
    defuse_attempts.append((
        str(i),
        str(match_id),
        str(scenario_id),
        str(captain_id),
        sql_string(chosen_wire),
        "1" if successful else "0",
        str(time_left),
        sql_datetime(attempted),
    ))
lines.append(insert_rows(
    "DEFUSE_ATTEMPT",
    ["ID", "GAME_MATCH_ID", "DEFUSE_SCENARIO_ID", "CAPTAIN_USER_ID", "CHOSEN_WIRE", "IS_SUCCESS", "TIME_LEFT_SEC", "ATTEMPT_TIMESTAMP"],
    defuse_attempts,
))
lines.append("")

location_names = [
    "Submarine", "Casino", "Space Station", "Pirate Ship", "Hospital",
    "Bank", "Cinema", "Supermarket", "Restaurant", "School",
]
spy_locations = []
for i in range(1, ROW_COUNT + 1):
    location = location_names[(i - 1) % len(location_names)]
    category = random.choice(["Public", "Travel", "Work", "Entertainment"])
    difficulty = random.choice(["Easy", "Medium", "Hard"])
    spy_locations.append((
        str(i),
        sql_string(f"{location} {i}"),
        sql_string(category),
        sql_string(difficulty),
    ))
lines.append(insert_rows(
    "SPY_LOCATION",
    ["ID", "LOCATION_NAME", "CATEGORY", "DIFFICULTY"],
    spy_locations,
))
lines.append("")

spy_rounds = []
for i in range(1, ROW_COUNT + 1):
    match_id = i
    location_id = ((i - 1) % ROW_COUNT) + 1
    spy_id = ((i - 1) * 23 % ROW_COUNT) + 1
    guessed_id = "NULL" if i % 11 == 0 else str(((i - 1) * 5 % ROW_COUNT) + 1)
    spy_won = i % 4 != 0
    round_time = base_timestamp(i - 1) + timedelta(minutes=25)
    spy_rounds.append((
        str(i),
        str(match_id),
        str(location_id),
        str(spy_id),
        guessed_id,
        "1" if spy_won else "0",
        sql_datetime(round_time),
    ))
lines.append(insert_rows(
    "SPY_ROUND",
    ["ID", "GAME_MATCH_ID", "SPY_LOCATION_ID", "SPY_USER_ID", "GUESSED_LOCATION_ID", "SPY_WON", "ROUND_TIMESTAMP"],
    spy_rounds,
))
lines.append("")

achievement_catalog = [
    ("First Host", "Hosted a room for the first time", 100),
    ("Bluff Master", "Tricked at least five players", 250),
    ("Wire Expert", "Successfully defused five bombs", 300),
    ("Perfect Spy", "Won a spy round with no suspicion", 275),
    ("Party Veteran", "Completed 10 game matches", 500),
]
achievements = []
for i in range(1, ROW_COUNT + 1):
    title, description, reward = achievement_catalog[(i - 1) % len(achievement_catalog)]
    achievements.append((
        str(i),
        sql_string(f"{title} {i}"),
        sql_string(f"{description} Milestone {i}."),
        str(reward + ((i - 1) % 5) * 25),
    ))
lines.append(insert_rows(
    "ACHIEVEMENT",
    ["ID", "TITLE", "DESCRIPTION", "POINTS_REWARD"],
    achievements,
))
lines.append("")

unlocks = []
for i in range(1, ROW_COUNT + 1):
    user_id = i
    achievement_id = ((i - 1) * 29 % ROW_COUNT) + 1
    unlocked = base_timestamp(i - 1) + timedelta(days=30)
    unlocks.append((
        str(user_id),
        str(achievement_id),
        sql_datetime(unlocked),
    ))
lines.append(insert_rows(
    "USER_has_ACHIEVEMENT",
    ["USER_ID", "ACHIEVEMENT_ID", "UNLOCK_TIMESTAMP"],
    unlocks,
))
lines.append("")
lines.append("SET FOREIGN_KEY_CHECKS = 1;")

OUTPUT_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
print(f"Generated {OUTPUT_FILE} with {ROW_COUNT} rows per table.")
