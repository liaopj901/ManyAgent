def bubble_sort(items):
    """Sort a list of integers in place, in ascending order, and return it.

    Adjacent out-of-order pairs are swapped on each pass, moving larger values
    toward the end.  A pass without swaps means the list is already sorted, so
    the remaining passes can be skipped.

    Time complexity is O(n^2) in the average and worst cases; extra space is
    O(1).  The input list itself is modified and returned.
    """
    for end in range(len(items) - 1, 0, -1):
        swapped = False
        for i in range(end):
            if items[i] > items[i + 1]:
                items[i], items[i + 1] = items[i + 1], items[i]
                swapped = True
        if not swapped:
            break
    return items
